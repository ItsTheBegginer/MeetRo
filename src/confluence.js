import {
  confluencePageUrl,
  confluenceRequest,
  failure,
  requestJson,
} from './shared';

const MAX_PAGE_TEXT_LENGTH = 12000;

function extractPageId(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    return null;
  }

  const input = value.trim();
  if (/^\d+$/.test(input)) {
    return input;
  }

  try {
    const url = new URL(input);
    const pathMatch = url.pathname.match(/\/pages\/(\d+)(?:\/|$)/);
    const queryId = url.searchParams.get('pageId');
    const pageId = pathMatch?.[1] ?? queryId;

    return pageId && /^\d+$/.test(pageId) ? pageId : null;
  } catch {
    return null;
  }
}

function decodeHtmlEntities(value) {
  const namedEntities = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"',
  };

  return value
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code) => {
      if (code[0] !== '#') {
        return namedEntities[code.toLowerCase()] ?? entity;
      }

      const radix = code[1].toLowerCase() === 'x' ? 16 : 10;
      const digits = code.slice(radix === 16 ? 2 : 1);
      const point = Number.parseInt(digits, radix);

      return Number.isFinite(point) && point <= 0x10ffff
        ? String.fromCodePoint(point)
        : entity;
    });
}

function storageToText(storageValue) {
  if (typeof storageValue !== 'string' || storageValue === '') {
    return '';
  }

  return decodeHtmlEntities(
    storageValue
      .replace(/<\s*(script|style)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
      .replace(/<\s*br\b[^>]*\/?>/gi, '\n')
      .replace(/<\s*\/\s*(p|div|li|tr|h[1-6]|blockquote|pre)\s*>/gi, '\n')
      .replace(/<\s*\/\s*(td|th)\s*>/gi, '\t')
      .replace(/<[^>]*>/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n'),
  ).trim();
}

export async function getMeetingNotes(payload) {
  const pageId = extractPageId(payload?.pageIdOrUrl);
  if (!pageId) {
    return failure(
      'A valid Confluence page ID or URL is required.',
      'Provide the numeric page ID or a Confluence URL containing its page ID.',
    );
  }

  const response = await requestJson(
    () => confluenceRequest(`/wiki/api/v2/pages/${pageId}?body-format=storage`, {
      headers: { Accept: 'application/json' },
    }),
    'Confluence',
  );
  if (!response.ok) {
    return response;
  }

  const page = response.data;
  if (!page || typeof page !== 'object' || typeof page.id !== 'string') {
    return failure(
      'Confluence returned an invalid page response.',
      'Check that the page exists and that the current user can view it.',
    );
  }

  const bodyValue = page.body?.storage?.value;
  const completeText = storageToText(bodyValue);
  const text = completeText.slice(0, MAX_PAGE_TEXT_LENGTH);

  return {
    ok: true,
    pageId: page.id,
    title: typeof page.title === 'string' ? page.title : '',
    text,
    truncated: completeText.length > text.length,
    url: confluencePageUrl(page),
  };
}
