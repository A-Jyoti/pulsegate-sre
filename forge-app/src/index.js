import { uiResolverHandler } from './handlers/uiResolvers.js';
import { handleRovoAction } from './handlers/rovoActions.js';
import { handleWorkflowValidator } from './handlers/workflowValidator.js';
import { handleWebTriggerIngress } from './handlers/webTriggers.js';
import {
  handleJiraProductTrigger,
  handleQueueEvent,
  handleRunbookBylineProperties,
} from './handlers/eventConsumers.js';

export const uiResolver = uiResolverHandler;

export const rovoActionRouter = async (payload, context) => {
  return await handleRovoAction(payload, context);
};

export const asyncOpsConsumer = async (event, context) => {
  return await handleQueueEvent(event, context);
};

export const workflowAndEvents = async (payload, context) => {
  if (payload?.extension?.type === 'confluence:contentBylineItem') {
    return await handleRunbookBylineProperties(payload, context);
  }
  if (payload?.transition && payload?.issue) {
    return await handleWorkflowValidator(payload, context);
  }
  if (payload?.eventType || payload?.issue) {
    return await handleJiraProductTrigger(payload, context);
  }
  return { result: true };
};

export const realtimeIngress = async (request, context) => {
  return await handleWebTriggerIngress(request, context);
};
