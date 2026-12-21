"""Deterministic Statistical Canary Judge & Telemetry Simulator.

Uses Welch's unequal-variances t-test and Student's t CDF (via regularized incomplete
beta in pure Python) to evaluate canary vs. baseline latency and 5xx error rates.
"""

from __future__ import annotations

import asyncio
import math
from typing import Awaitable, Callable, List, Optional, Tuple

from .models import CanaryScenario, TelemetryTick
from .store import SimulationRun, store


def _betacf(a: float, b: float, x: float) -> float:
    """Continued fraction for incomplete beta function (Numerical Recipes)."""
    max_iter = 200
    eps = 3.0e-12
    fpmin = 1.0e-30
    qab = a + b
    qap = a + 1.0
    qam = a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < fpmin:
        d = fpmin
    d = 1.0 / d
    h = d
    for m in range(1, max_iter + 1):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < eps:
            break
    return h


def regularized_incomplete_beta(a: float, b: float, x: float) -> float:
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    bt = math.exp(
        math.lgamma(a + b)
        - math.lgamma(a)
        - math.lgamma(b)
        + a * math.log(x)
        + b * math.log(1.0 - x)
    )
    if x < (a + 1.0) / (a + b + 2.0):
        return bt * _betacf(a, b, x) / a
    return 1.0 - bt * _betacf(b, a, 1.0 - x) / b


def welch_t_test(baseline: List[float], canary: List[float]) -> Tuple[float, float, float]:
    """Computes two-sample Welch's t-statistic, degrees of freedom, and two-sided p-value."""
    n1 = len(baseline)
    n2 = len(canary)
    if n1 < 2 or n2 < 2:
        return 0.0, 1.0, 1.0

    mean1 = sum(baseline) / n1
    mean2 = sum(canary) / n2
    var1 = sum((x - mean1) ** 2 for x in baseline) / (n1 - 1)
    var2 = sum((x - mean2) ** 2 for x in canary) / (n2 - 1)

    se1 = var1 / n1
    se2 = var2 / n2
    se_sum = se1 + se2
    if se_sum <= 1e-12:
        return 0.0, float(n1 + n2 - 2), 1.0

    t_stat = (mean2 - mean1) / math.sqrt(se_sum)
    denom = (se1**2) / (n1 - 1) + (se2**2) / (n2 - 1)
    df = (se_sum**2) / denom if denom > 1e-15 else float(n1 + n2 - 2)
    x = df / (df + t_stat * t_stat)
    p_value = regularized_incomplete_beta(0.5 * df, 0.5, x)
    return round(t_stat, 4), round(df, 2), round(max(min(p_value, 1.0), 0.0), 8)


def percentile_95(samples: List[float]) -> float:
    if not samples:
        return 0.0
    ordered = sorted(samples)
    idx = min(len(ordered) - 1, max(0, int(math.ceil(0.95 * len(ordered))) - 1))
    return round(ordered[idx], 2)


def generate_step_samples(
    scenario: CanaryScenario, step: int
) -> Tuple[List[float], List[float], float, float, float, int]:
    """Deterministic telemetry sample generator for repeatable demos and statistical tests."""
    # Stable baseline p95 ~138-146ms, 5xx ~0.12%
    base_offsets = [-18, -11, -6, -3, 0, 2, 5, 8, 12, 17, 21, 26]
    baseline = [120.0 + off + ((step * 3 + i) % 5) for i, off in enumerate(base_offsets)]
    baseline_err = round(0.11 + (step % 3) * 0.02, 2)

    traffic_schedule = [5, 5, 10, 25, 25, 50, 50, 75, 100, 100]
    traffic_pct = traffic_schedule[min(step - 1, len(traffic_schedule) - 1)]

    if scenario == CanaryScenario.HEALTHY_ROLLOUT:
        canary = [118.0 + off + ((step * 2 + i) % 6) for i, off in enumerate(base_offsets)]
        canary_err = round(0.10 + (step % 3) * 0.02, 2)
        saturation = round(34.0 + (traffic_pct * 0.14), 1)
        return baseline, canary, baseline_err, canary_err, saturation, traffic_pct

    # DEGRADED_CHECKOUT_SPIKE: clean through step 2, slight drift at step 3, severe spike at step 4+
    if step <= 2:
        canary = [122.0 + off + (i % 4) for i, off in enumerate(base_offsets)]
        canary_err = 0.14
        saturation = 38.0
    elif step == 3:
        canary = [155.0 + off * 1.4 + (i * 3) for i, off in enumerate(base_offsets)]
        canary_err = 0.85
        saturation = 61.5
    else:
        spike_factor = 1.0 + (step - 4) * 0.12
        canary = [
            round((520.0 + off * 6.5 + (i * 19)) * spike_factor, 2)
            for i, off in enumerate(base_offsets)
        ]
        canary_err = round(min(9.8, 4.8 + (step - 4) * 0.75), 2)
        saturation = round(min(98.5, 86.0 + (step - 4) * 2.4), 1)

    return baseline, canary, baseline_err, canary_err, saturation, traffic_pct


def evaluate_tick(
    run: SimulationRun, step: int, total_steps: int
) -> TelemetryTick:
    baseline, canary, base_err, canary_err, saturation, traffic_pct = generate_step_samples(
        run.scenario, step
    )
    t_stat, df, p_val = welch_t_test(baseline, canary)
    base_p95 = percentile_95(baseline)
    canary_p95 = percentile_95(canary)

    is_degraded = (
        run.scenario == CanaryScenario.DEGRADED_CHECKOUT_SPIKE
        and (canary_p95 > 350.0 or canary_err > 1.0)
        and p_val < 0.01
    )

    if is_degraded:
        verdict = "DEGRADED_HALTED"
        suspect_commit = "8a4f2c"
        root_cause = (
            "PgBouncer/Hikari connection-pool exhaustion on POST /v2/checkout/confirm "
            f"(canary p95 {canary_p95}ms vs baseline {base_p95}ms, 5xx {canary_err}%, p={p_val})"
        )
    elif step >= total_steps and run.scenario == CanaryScenario.HEALTHY_ROLLOUT:
        verdict = "PROMOTED_100"
        suspect_commit = None
        root_cause = None
    elif run.scenario == CanaryScenario.DEGRADED_CHECKOUT_SPIKE and step == 3:
        verdict = "DRIFT_WARNING"
        suspect_commit = "8a4f2c"
        root_cause = "Early latency drift detected on checkout-api canary pods; inspecting pool metrics"
    else:
        verdict = "HEALTHY_BAKING"
        suspect_commit = None
        root_cause = None

    return TelemetryTick(
        runId=run.run_id,
        cloudId=run.cloud_id,
        issueKey=run.issue_key,
        serviceId=run.service_id,
        scenario=run.scenario,
        step=step,
        totalSteps=total_steps,
        trafficPct=traffic_pct,
        baselineP95Ms=base_p95,
        canaryP95Ms=canary_p95,
        baselineErrorRatePct=base_err,
        canaryErrorRatePct=canary_err,
        saturationPct=saturation,
        welchTStat=t_stat,
        degreesOfFreedom=df,
        pValue=p_val,
        verdict=verdict,
        suspectCommit=suspect_commit,
        rootCauseSummary=root_cause,
    )


async def run_canary_evaluation_loop(
    run: SimulationRun,
    total_steps: int = 10,
    interval_seconds: float = 1.5,
    on_tick: Optional[Callable[[TelemetryTick], Awaitable[None]]] = None,
    on_degraded: Optional[Callable[[TelemetryTick], Awaitable[None]]] = None,
    on_healthy_complete: Optional[Callable[[TelemetryTick], Awaitable[None]]] = None,
    is_cancelled: Optional[Callable[[], bool]] = None,
) -> TelemetryTick:
    """Runs progressive delivery evaluation ticks and triggers halt or promotion callbacks."""
    last_tick: Optional[TelemetryTick] = None
    run.status = "RUNNING"
    store.save_run(run)

    for step in range(1, total_steps + 1):
        if is_cancelled and is_cancelled():
            run.status = "CANCELED"
            store.save_run(run)
            break

        tick = evaluate_tick(run, step, total_steps)
        run.ticks.append(tick)
        last_tick = tick
        store.save_run(run)

        if on_tick:
            await on_tick(tick)

        if tick.verdict == "DEGRADED_HALTED":
            run.status = "AWAITING_APPROVAL"
            store.save_run(run)
            if on_degraded:
                await on_degraded(tick)
            return tick

        if step < total_steps:
            await asyncio.sleep(interval_seconds)

    if last_tick and run.status == "RUNNING":
        run.status = "PROMOTED"
        store.save_run(run)
        if on_healthy_complete:
            await on_healthy_complete(last_tick)

    assert last_tick is not None
    return last_tick
