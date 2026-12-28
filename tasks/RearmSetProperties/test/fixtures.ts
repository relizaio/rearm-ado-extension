// Shared fixtures: the CLI's setproperties JSON as rearm-cli writes it
// (asciiJSON: two-space indent, this field order), and the fixed values of the
// design's test section.

export const KEY_SECRET = 'K-SECRET-1';
export const KEY_ID = 'K-ID-1';
export const VCS_URI = 'https://acme@dev.azure.com/acme/web/_git/shop';
export const COMMIT_DATE = '2026-12-20T10:00:00+02:00';

export interface CliProperty {
    key: string;
    value: string;
}

function cliJson(fields: {
    result: string; error: string | null; outcome: string | null; source: string | null;
    repositoryUri: string | null; properties?: CliProperty[];
}): string {
    const doc = {
        vcsUri: 'dev.azure.com/acme/web/_git/shop',
        component: null,
        observedAt: '2026-12-20T08:00:00.000Z',
        includeKeys: [],
        allowEmpty: false,
        properties: fields.properties || [{ key: 'team', value: 'a' }],
        result: fields.result,
        error: fields.error,
        outcome: fields.outcome,
        source: fields.source,
        repositoryUri: fields.repositoryUri
    };
    return JSON.stringify(doc, null, 2) + '\n';
}

export function okJson(): string {
    return cliJson({
        result: 'OK', error: null, outcome: 'CHANGED', source: 'CI_KEY',
        repositoryUri: 'dev.azure.com/acme/web/_git/shop'
    });
}

export function failedJson(error: string, properties?: CliProperty[]): string {
    return cliJson({ result: 'FAILED', error, outcome: null, source: null, repositoryUri: null, properties });
}

export const STALE_ERROR = 'ReARM refused the write: observedAt: the stored CI_KEY set of this repository was observed '
    + 'later; nothing was written';
