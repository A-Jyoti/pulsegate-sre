import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

test('manifest.yml respects app.rovo limits and required modules', () => {
  const manifest = fs.readFileSync(path.join(root, 'manifest.yml'), 'utf8');
  assert.match(manifest, /tag:\s*pulsegte/);
  assert.match(manifest, /rovo:agentConnector:/);
  assert.match(manifest, /rovo:agent:/);
  assert.match(manifest, /rovo:skill:/);
  assert.match(manifest, /rovo:mcp:/);
  assert.match(manifest, /jira:issuePanel:/);
  assert.match(manifest, /jira:workflowValidator:/);
  assert.match(manifest, /jiraServiceManagement:queuePage:/);
  assert.match(manifest, /confluence:contentBylineItem:/);
  assert.match(manifest, /macro:/);
  assert.match(manifest, /read:graph:issue:jira/);
});

test('Teamwork Graph query includes valid pulsegate_ operation name', () => {
  const twg = fs.readFileSync(path.join(root, 'src', 'services', 'teamworkGraph.js'), 'utf8');
  assert.match(twg, /TWG_WORK_ITEM_OPERATION\s*=\s*'pulsegate_workItemBlastContext'/);
  assert.match(twg, /!result\.errors\?\.length\s*&&\s*result\.data/);
});

test('Rovo skills have valid frontmatter matching directory names', () => {
  for (const skillName of ['blast-radius-audit', 'canary-postmortem-sync']) {
    const skillPath = path.join(root, 'skills', skillName, 'SKILL.md');
    const content = fs.readFileSync(skillPath, 'utf8');
    assert.match(content, new RegExp(`^---[\\s\\S]*name:\\s*${skillName}[\\s\\S]*---`));
  }
});
