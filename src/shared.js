import api from '@forge/api';

export function failure(error, hint) {
  return { ok: false, error, hint };
}

export function confluencePageUrl(page) {
  const webui = page?._links?.webui;
  const base = page?._links?.base;
  if (typeof webui !== 'string' || webui === '') {
    return '';
  }

  try {
    if (/^https?:\/\//i.test(webui)) {
      return new URL(webui).toString();
    }

    if (typeof base !== 'string' || base === '') {
      return '';
    }

    const baseUrl = new URL(base);
    const basePath = baseUrl.pathname.replace(/\/+$/, '');
    const pagePath = webui.startsWith('/') ? webui : `/${webui}`;
    const fullPath = basePath && pagePath !== basePath && !pagePath.startsWith(`${basePath}/`)
      ? `${basePath}${pagePath}`
      : pagePath;

    return new URL(fullPath, baseUrl.origin).toString();
  } catch {
    return '';
  }
}

export async function requestJson(makeRequest, product) {
  let response;

  try {
    response = await makeRequest();
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Unknown request error';
    return failure(`${product} request failed.`, detail);
  }

  const bodyText = await response.text();
  let data = null;
  let validJson = true;

  if (bodyText) {
    try {
      data = JSON.parse(bodyText);
    } catch {
      validJson = false;
      data = { message: bodyText };
    }
  }

  if (response.ok && !validJson) {
    return failure(
      `${product} returned an invalid response.`,
      'Retry the request. If the problem continues, check the app logs.',
    );
  }

  if (!response.ok) {
    const apiMessages = [
      ...(Array.isArray(data?.errorMessages) ? data.errorMessages : []),
      ...(data?.errors && typeof data.errors === 'object'
        ? Object.values(data.errors)
        : []),
      ...(typeof data?.message === 'string' ? [data.message] : []),
    ].filter((message) => typeof message === 'string');
    const detail = apiMessages.join('; ').slice(0, 300);
    const hint = response.status === 401 || response.status === 403
      ? 'Check that the current user has the required product permissions and that the app has been installed with its requested scopes.'
      : 'Check the request values and try again.';

    return failure(
      `${product} API returned HTTP ${response.status}${detail ? `: ${detail}` : '.'}`,
      hint,
    );
  }

  if (bodyText && (data === null || typeof data !== 'object')) {
    return failure(`${product} returned an unexpected response.`, 'Retry the request.');
  }

  return { ok: true, data };
}

export function jiraRequest(path, options) {
  return api.asUser().requestJira(path, options);
}

export function confluenceRequest(path, options) {
  return api.asUser().requestConfluence(path, options);
}
