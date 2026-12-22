import api, { route } from '@forge/api';
import { getExternalTopology } from './storage.js';

/**
 * Curated Teamwork Graph query.
 * IMPORTANT: Operation name MUST match `[company]_[operation]` (company >= 3 chars,
 * operation >= 4 chars). Missing or invalid operation names return HTTP 200 with a
 * DataFetchingException inside `errors`.
 */
export const TWG_WORK_ITEM_OPERATION = 'pulsegate_workItemBlastContext';

export const TWG_WORK_ITEM_QUERY = `
query ${TWG_WORK_ITEM_OPERATION}($workItemAri: ID!, $userAri: ID!) {
  jiraWorkItemHierarchy(id: $workItemAri, kinds: [PARENT, CHILD, BLOCKS, BLOCKED_BY, LINKED], first: 20) {
    edges {
      node {
        __typename
        ... on JiraWorkItem {
          id
          key
          summary
          status {
            name
          }
        }
      }
    }
  }
  jiraWorkItemDevelopmentArtifacts(id: $workItemAri, first: 20) {
    edges {
      node {
        __typename
        ... on ExternalPullRequest {
          id
          title
          containerId
        }
        ... on ExternalRepository {
          id
          name
        }
      }
    }
  }
  jiraWorkItemLinkedExternalDeployments(id: $workItemAri, first: 10) {
    edges {
      node {
        __typename
        ... on ExternalDeployment {
          id
          displayName
          environment {
            displayName
            type
          }
          state
        }
      }
    }
  }
  atlassianUserInTeams(userId: $userAri, first: 10) {
    edges {
      node {
        __typename
        ... on AtlassianTeam {
          id
          displayName
        }
      }
    }
  }
}
`;

export const TWG_SUPPORTED_SUBSET_QUERY = `
query ${TWG_WORK_ITEM_OPERATION}($workItemAri: ID!, $userAri: ID!) {
  jiraWorkItemDevelopmentArtifacts(id: $workItemAri, first: 20) {
    edges {
      node {
        __typename
        ... on ExternalPullRequest {
          id
          title
          containerId
        }
        ... on ExternalRepository {
          id
          name
        }
      }
    }
  }
  jiraWorkItemLinkedExternalDeployments(id: $workItemAri, first: 10) {
    edges {
      node {
        __typename
        ... on ExternalDeployment {
          id
          displayName
          environment {
            displayName
            type
          }
          state
        }
      }
    }
  }
  atlassianUserInTeams(userId: $userAri, first: 10) {
    edges {
      node {
        __typename
        ... on AtlassianTeam {
          id
          displayName
        }
      }
    }
  }
}
`;

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callTwgWithRetry(query, variables) {
  const delays = [150, 450];
  let lastError = null;

  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      const response = await api.asUser().requestTeamworkGraph(query, variables);
      if (response && typeof response.json === 'function') {
        if (response.status === 429 || response.status >= 500) {
          throw new Error(`TWG HTTP ${response.status}`);
        }
        const json = await response.json();
        return json;
      }
      return response;
    } catch (err) {
      lastError = err;
      if (attempt < delays.length) {
        await sleep(delays[attempt]);
      }
    }
  }
  throw lastError;
}

function extractTwgNodes(data) {
  const nodes = [];
  const edges = [];

  const pushEdges = (conn, edgeLabel) => {
    for (const edge of conn?.edges || []) {
      const node = edge?.node;
      if (!node) continue;
      const label =
        node.key && node.summary
          ? `${node.key}: ${node.summary}`
          : node.summary || node.title || node.name || node.displayName || node.id || node.__typename;
      nodes.push({
        id: node.id || label,
        type: node.__typename || 'Unknown',
        label,
        meta: node.status?.name || node.state || node.environment?.displayName || '',
      });
      edges.push({ relation: edgeLabel, target: label, targetType: node.__typename || 'Unknown' });
    }
  };

  pushEdges(data?.jiraWorkItemHierarchy, 'WORK_ITEM_HIERARCHY');
  pushEdges(data?.jiraWorkItemDevelopmentArtifacts, 'DEV_ARTIFACT');
  pushEdges(data?.jiraWorkItemLinkedExternalDeployments, 'DEPLOYMENT');
  pushEdges(data?.atlassianUserInTeams, 'TEAM_OWNERSHIP');

  return { nodes, edges };
}

async function fetchRestFallback(issueKey, accountId) {
  const nodes = [];
  const edges = [];

  try {
    const issueRes = await api
      .asApp()
      .requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,issuelinks,assignee,project`);
    if (issueRes.ok) {
      const issue = await issueRes.json();
      nodes.push({
        id: issue.key,
        type: 'JiraWorkItem',
        label: `${issue.key}: ${issue.fields?.summary || ''}`,
        meta: issue.fields?.project?.key || '',
      });

      for (const link of issue.fields?.issuelinks || []) {
        const linked = link.outwardIssue || link.inwardIssue;
        if (linked) {
          nodes.push({
            id: linked.key,
            type: 'JiraWorkItem',
            label: `${linked.key}: ${linked.fields?.summary || 'Linked work item'}`,
            meta: linked.fields?.status?.name || '',
          });
          edges.push({
            relation: link.type?.outward || link.type?.name || 'RELATES_TO',
            target: linked.key,
            targetType: 'JiraWorkItem',
          });
        }
      }
    }

    const remoteRes = await api
      .asApp()
      .requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`);
    if (remoteRes.ok) {
      const links = await remoteRes.json();
      for (const rl of links || []) {
        nodes.push({
          id: String(rl.id || rl.object?.url),
          type: 'ConfluenceOrExternalLink',
          label: rl.object?.title || rl.object?.url || 'Remote Link',
          meta: rl.relationship || 'links',
        });
        edges.push({
          relation: 'LINKS_RESOURCE',
          target: rl.object?.title || rl.object?.url,
          targetType: 'RemoteLink',
        });
      }
    }
  } catch (err) {
    // Graceful degradation even if issueKey is a demo key before Jira sync
  }

  const externalTopo = await getExternalTopology();
  for (const extNode of externalTopo.nodes || []) {
    nodes.push({ ...extNode, type: extNode.type || 'ExternalService' });
  }
  for (const extEdge of externalTopo.edges || []) {
    edges.push(extEdge);
  }

  return { nodes, edges, accountId };
}

/**
 * Queries Teamwork Graph via curated operation-named GraphQL and falls back gracefully
 * to Jira/Confluence REST + ingested service topology when org-admin graph scopes
 * or user context are unavailable.
 */
export async function queryBlastRadiusGraph({ cloudId, issueId, issueKey, accountId, useAsUser = true }) {
  const started = Date.now();
  const workItemAri = issueId
    ? `ari:cloud:jira:${cloudId}:issue/${issueId}`
    : `ari:cloud:jira:${cloudId}:issue/${issueKey}`;
  const userAri = accountId
    ? `ari:cloud:identity::user/${accountId}`
    : `ari:cloud:identity::user/unknown`;

  let twgError = null;

  if (useAsUser && cloudId && issueId) {
    try {
      let executedQuery = TWG_WORK_ITEM_QUERY;
      let result = await callTwgWithRetry(executedQuery, { workItemAri, userAri });
      const errMsg = result?.errors?.map((e) => e.message).join('; ') || '';
      if (result?.errors?.length && errMsg.includes('not implemented')) {
        executedQuery = TWG_SUPPORTED_SUBSET_QUERY;
        result = await callTwgWithRetry(executedQuery, { workItemAri, userAri });
      }
      if (result && !result.errors?.length && result.data) {
        const { nodes, edges } = extractTwgNodes(result.data);
        const externalTopo = await getExternalTopology();
        const combinedNodes = [...nodes, ...(externalTopo.nodes || [])];
        const combinedEdges = [...edges, ...(externalTopo.edges || [])];

        return {
          mode: 'LIVE_TWG',
          operationName: TWG_WORK_ITEM_OPERATION,
          query: executedQuery.trim(),
          variables: { workItemAri, userAri },
          latencyMs: Date.now() - started,
          nodeCount: combinedNodes.length,
          edgeCount: combinedEdges.length,
          nodes: combinedNodes,
          edges: combinedEdges,
          errorDiagnostics: null,
        };
      }
      twgError = result?.errors?.map((e) => e.message).join('; ') || 'Empty TWG data response';
    } catch (err) {
      twgError = err?.message || String(err);
    }
  } else {
    twgError = !useAsUser
      ? 'Invoked in app/system context (TWG requires user context); using REST + Topology Graph fallback'
      : 'Missing cloudId or issueId for TWG ARI traversal';
  }

  const fallback = await fetchRestFallback(issueKey, accountId);
  return {
    mode: 'REST_FALLBACK',
    operationName: TWG_WORK_ITEM_OPERATION,
    query: TWG_WORK_ITEM_QUERY.trim(),
    variables: { workItemAri, userAri },
    latencyMs: Date.now() - started,
    nodeCount: fallback.nodes.length,
    edgeCount: fallback.edges.length,
    nodes: fallback.nodes,
    edges: fallback.edges,
    errorDiagnostics: twgError,
  };
}
