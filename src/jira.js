import {
  confluencePageUrl,
  confluenceRequest,
  failure,
  jiraRequest,
  requestJson,
} from './shared';

const MAX_TASKS = 25;
const SOURCE_LABEL_PREFIX = 'meetro-source-';
const SOURCE_LABEL = 'meetro';

function isValidDueDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function parseTasks(tasksJson) {
  if (typeof tasksJson !== 'string') {
    return { error: 'Tasks must be provided as a JSON array.' };
  }

  let tasks;
  try {
    tasks = JSON.parse(tasksJson);
  } catch {
    return { error: 'Tasks JSON could not be parsed.' };
  }

  if (!Array.isArray(tasks) || tasks.length === 0 || tasks.length > MAX_TASKS) {
    return { error: `Provide between 1 and ${MAX_TASKS} tasks.` };
  }

  for (const [index, task] of tasks.entries()) {
    if (!task || typeof task !== 'object' || Array.isArray(task)) {
      return { error: `Task ${index + 1} must be an object.` };
    }
    if (typeof task.summary !== 'string' || task.summary.trim() === '' || task.summary.length > 255) {
      return { error: `Task ${index + 1} needs a non-empty summary of at most 255 characters.` };
    }
    if (task.assigneeAccountId !== undefined
      && (typeof task.assigneeAccountId !== 'string' || task.assigneeAccountId.trim() === '')) {
      return { error: `Task ${index + 1} has an invalid assigneeAccountId.` };
    }
    if (task.dueDate !== undefined && !isValidDueDate(task.dueDate)) {
      return { error: `Task ${index + 1} dueDate must be a valid YYYY-MM-DD date.` };
    }
    if (task.sourceQuote !== undefined
      && (typeof task.sourceQuote !== 'string' || task.sourceQuote.length > 5000)) {
      return { error: `Task ${index + 1} sourceQuote must be text of at most 5000 characters.` };
    }
  }

  return { tasks };
}

function taskDescription(sourceQuote) {
  if (typeof sourceQuote !== 'string' || sourceQuote.trim() === '') {
    return undefined;
  }

  return {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: `Source quote: ${sourceQuote.trim()}` }],
      },
    ],
  };
}

function jiraIssueUrl(project, issueKey) {
  try {
    const origin = new URL(project.self).origin;
    return new URL(`/browse/${encodeURIComponent(issueKey)}`, origin).toString();
  } catch {
    return '';
  }
}

async function getExistingIssues(projectKey, sourceLabel) {
  const jql = `project = "${projectKey}" AND labels = "${sourceLabel}"`;
  const issues = [];
  let nextPageToken;

  do {
    const params = new URLSearchParams({
      jql,
      maxResults: '100',
      fields: 'summary,key',
    });
    if (nextPageToken) {
      params.set('nextPageToken', nextPageToken);
    }

    const response = await requestJson(
      () => jiraRequest(`/rest/api/3/search/jql?${params.toString()}`, {
        headers: { Accept: 'application/json' },
      }),
      'Jira',
    );
    if (!response.ok) {
      return response;
    }

    if (!Array.isArray(response.data?.issues)) {
      return failure(
        'Jira returned an invalid issue-search response.',
        'Check the Jira permissions and try again.',
      );
    }
    issues.push(...response.data.issues);
    nextPageToken = response.data.nextPageToken;

    if (issues.length > 1000 && nextPageToken) {
      return failure(
        'Too many matching issues to safely check for duplicates.',
        'Narrow the source page or project before retrying.',
      );
    }
  } while (nextPageToken);

  return { ok: true, issues };
}

async function getConfluenceSource(sourcePageId) {
  const response = await requestJson(
    () => confluenceRequest(`/wiki/api/v2/pages/${sourcePageId}`, {
      headers: { Accept: 'application/json' },
    }),
    'Confluence',
  );
  if (!response.ok) {
    return response;
  }

  const page = response.data;
  if (!page || typeof page.id !== 'string' || typeof page.title !== 'string') {
    return failure(
      'Confluence returned an invalid source-page response.',
      'Check that the page exists and that the current user can view it.',
    );
  }

  const url = confluencePageUrl(page);
  if (!url) {
    return failure(
      'Confluence did not return a valid link for the source page.',
      'Open the page in Confluence and retry.',
    );
  }

  return { ok: true, page: { title: page.title, url } };
}

export async function listJiraProjects() {
  const response = await requestJson(
    () => jiraRequest('/rest/api/3/project/search?startAt=0&maxResults=100', {
      headers: { Accept: 'application/json' },
    }),
    'Jira',
  );
  if (!response.ok) {
    return response;
  }

  const projects = response.data?.values;
  if (!Array.isArray(projects)) {
    return failure(
      'Jira returned an invalid project-search response.',
      'Check the Jira permissions and try again.',
    );
  }

  return {
    ok: true,
    projects: projects.map(({ key, name }) => ({ key, name })),
    total: response.data.total,
    truncated: response.data.isLast === false,
  };
}

export async function findJiraUser(payload) {
  const query = typeof payload?.query === 'string' ? payload.query.trim() : '';
  if (!query || query.length > 255) {
    return failure(
      'A search term of 1 to 255 characters is required.',
      'Provide a name or email address.',
    );
  }

  const params = new URLSearchParams({ query, maxResults: '10' });
  const response = await requestJson(
    () => jiraRequest(`/rest/api/3/user/search?${params.toString()}`, {
      headers: { Accept: 'application/json' },
    }),
    'Jira',
  );
  if (!response.ok) {
    return response;
  }
  if (!Array.isArray(response.data)) {
    return failure(
      'Jira returned an invalid user-search response.',
      'Check the Jira permissions and try again.',
    );
  }

  const candidates = response.data
    .filter((user) => typeof user.accountId === 'string' && typeof user.displayName === 'string')
    .map(({ accountId, displayName }) => ({ accountId, displayName }));

  return {
    ok: true,
    count: candidates.length,
    resolution: candidates.length === 0
      ? 'no_matches'
      : candidates.length === 1
        ? 'unique_match'
        : 'ambiguous',
    candidates,
    hint: candidates.length === 0
      ? 'No matching user was found; ask for another name or email.'
      : candidates.length > 1
        ? 'More than one user matched; ask the user to choose a candidate.'
        : 'Confirm the candidate is the intended person before assigning work.',
  };
}

export async function createJiraIssues(payload) {
  const projectKey = typeof payload?.projectKey === 'string' ? payload.projectKey.trim() : '';
  const sourcePageId = typeof payload?.sourcePageId === 'string'
    ? payload.sourcePageId.trim()
    : '';
  if (!/^[A-Z][A-Z0-9_]{0,49}$/i.test(projectKey)) {
    return failure('A valid Jira project key is required.', 'Choose a project from list_jira_projects.');
  }
  if (!/^\d+$/.test(sourcePageId)) {
    return failure('A numeric source Confluence page ID is required.', 'Use the ID returned by get_meeting_notes.');
  }

  const parsed = parseTasks(payload.tasksJson);
  if (parsed.error) {
    return failure(parsed.error, 'Provide valid task data and try again.');
  }
  const tasks = parsed.tasks.map((task) => ({ ...task, summary: task.summary.trim() }));
  const dryRun = payload.dryRun !== false;
  const confirmed = payload.confirmed === true;

  const projectResponse = await requestJson(
    () => jiraRequest(`/rest/api/3/project/${encodeURIComponent(projectKey)}`, {
      headers: { Accept: 'application/json' },
    }),
    'Jira',
  );
  if (!projectResponse.ok) {
    return projectResponse;
  }

  const sourceResponse = await getConfluenceSource(sourcePageId);
  if (!sourceResponse.ok) {
    return sourceResponse;
  }

  const sourceLabel = `${SOURCE_LABEL_PREFIX}${sourcePageId}`;
  const existingResponse = await getExistingIssues(projectKey, sourceLabel);
  if (!existingResponse.ok) {
    return existingResponse;
  }

  const existingForTask = (task) => existingResponse.issues.find(
    (issue) => issue.fields?.summary?.trim() === task.summary,
  );
  const preview = tasks.map((task) => {
    const existing = existingForTask(task);
    return {
      summary: task.summary,
      status: existing ? 'already_exists' : 'ready',
      existingIssueKey: existing?.key,
      assigneeAccountId: task.assigneeAccountId,
      dueDate: task.dueDate,
    };
  });

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      project: { key: projectKey, name: projectResponse.data?.name ?? '' },
      sourcePage: { id: sourcePageId, ...sourceResponse.page },
      preview,
      requiresConfirmation: true,
    };
  }

  if (!confirmed) {
    return failure(
      'Issue creation requires explicit confirmation.',
      'Show the dry-run preview and set confirmed true only after the user approves it.',
    );
  }

  const results = [];
  for (const task of tasks) {
    const existing = existingForTask(task);
    if (existing) {
      results.push({
        summary: task.summary,
        status: 'already_exists',
        key: existing.key,
        url: jiraIssueUrl(projectResponse.data, existing.key),
      });
      continue;
    }

    const fields = {
      project: { key: projectKey },
      summary: task.summary,
      issuetype: { name: 'Task' },
      labels: [SOURCE_LABEL, sourceLabel],
    };
    if (task.assigneeAccountId) {
      fields.assignee = { accountId: task.assigneeAccountId };
    }
    if (task.dueDate) {
      fields.duedate = task.dueDate;
    }
    const description = taskDescription(task.sourceQuote);
    if (description) {
      fields.description = description;
    }

    const createResponse = await requestJson(
      () => jiraRequest('/rest/api/3/issue', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fields }),
      }),
      'Jira',
    );
    if (!createResponse.ok) {
      results.push({
        summary: task.summary,
        status: 'failed',
        error: createResponse.error,
        hint: createResponse.hint,
      });
      continue;
    }

    const issueKey = createResponse.data?.key;
    if (typeof issueKey !== 'string') {
      results.push({
        summary: task.summary,
        status: 'failed',
        error: 'Jira created an issue but did not return its key.',
        hint: 'Check the project issues before retrying to avoid creating a duplicate.',
      });
      continue;
    }

    const linkResponse = await requestJson(
      () => jiraRequest(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/remotelink`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          object: {
            url: sourceResponse.page.url,
            title: sourceResponse.page.title,
          },
          relationship: 'created from',
        }),
      }),
      'Jira',
    );
    results.push({
      summary: task.summary,
      status: linkResponse.ok ? 'created' : 'created_with_warning',
      key: issueKey,
      url: jiraIssueUrl(projectResponse.data, issueKey),
      ...(linkResponse.ok
        ? {}
        : { warning: `Issue created, but the Confluence link could not be added: ${linkResponse.error}` }),
    });
  }

  return { ok: true, dryRun: false, results };
}

