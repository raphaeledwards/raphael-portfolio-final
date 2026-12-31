// Runs the rules deploy against a fake of Google's Rules API.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { deployRules } from '../scripts/deployRules.js';

const RELEASE = 'projects/p/releases/cloud.firestore';
let rulesets, live, writes, rejectRules, ignoreRelease;

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });

globalThis.fetch = async (url, { method, headers, body }) => {
    const path = String(url).replace('https://firebaserules.googleapis.com/v1/', '');
    if (headers.authorization !== 'Bearer t') return reply({ error: { message: 'bad token' } }, 401);
    if (method === 'GET' && path === RELEASE) return reply({ name: RELEASE, rulesetName: live });
    if (method === 'GET' && rulesets[path]) return reply({ name: path, source: { files: [{ content: rulesets[path] }] } });
    writes.push(`${method} ${path}`);
    const data = JSON.parse(body);
    if (method === 'POST' && path === 'projects/p/rulesets') {
        if (rejectRules) return reply({ error: { message: 'syntax error' } }, 400);
        rulesets['projects/p/rulesets/new'] = data.source.files[0].content;
        return reply({ name: 'projects/p/rulesets/new' });
    }
    if (method === 'PATCH' && path === RELEASE) {
        if (!ignoreRelease) live = data.release.rulesetName;
        return reply(data.release);
    }
    throw new Error(`Unexpected request in test: ${method} ${path}`);
};

beforeEach(() => {
    live = 'projects/p/rulesets/old';
    rulesets = { [live]: 'old\r\nrules' };
    writes = [];
    rejectRules = ignoreRelease = false;
});

const deploy = (rules, token = 't') => deployRules({ project: 'p', token, rules });

test('changes nothing when the live rules match, whatever the line endings', async () => {
    assert.deepEqual(await deploy('old\nrules'), { changed: false, ruleset: 'projects/p/rulesets/old' });
    assert.deepEqual(writes, []);
});

test('deploys changed rules and reports what they replaced', async () => {
    const result = await deploy('new rules');
    assert.deepEqual(result, { changed: true, ruleset: 'projects/p/rulesets/new', previous: 'projects/p/rulesets/old' });
    assert.equal(rulesets[live], 'new rules');
});

test('leaves the live rules alone when Google rejects the new ones', async () => {
    rejectRules = true;
    await assert.rejects(deploy('broken'), /400 syntax error/);
    assert.equal(live, 'projects/p/rulesets/old');
});

test('fails loudly without access, or if the release did not take', async () => {
    await assert.rejects(deploy('new rules', 'wrong'), /401 bad token/);
    ignoreRelease = true;
    await assert.rejects(deploy('new rules'), /do not match/);
});
