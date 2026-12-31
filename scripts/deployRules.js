// Makes the live Firestore rules match firestore.rules. Run by GitHub Actions
// on main (.github/workflows/test.yml); does nothing if they already match.
// Calls Google's API directly, so the job installs no packages while it holds
// deploy access, and its account needs only the Firebase Rules Admin role.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const API = 'https://firebaserules.googleapis.com/v1';
const unixLines = (text) => text.replace(/\r\n/g, '\n'); // deploys from Windows use CRLF

export async function deployRules({ project, token, rules }) {
    const call = async (path, method = 'GET', body) => {
        const res = await fetch(`${API}/${path}`, {
            method,
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            body: body && JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(`${method} ${path} failed: ${res.status} ${data.error?.message ?? ''}`);
        return data;
    };

    const release = `projects/${project}/releases/cloud.firestore`;
    const live = async () => {
        const { rulesetName } = await call(release);
        const { source } = await call(rulesetName);
        return { rulesetName, matches: source.files.length === 1 && unixLines(source.files[0].content) === unixLines(rules) };
    };

    const before = await live();
    if (before.matches) return { changed: false, ruleset: before.rulesetName };

    // Google rejects rules that don't compile here, before anything goes live
    const { name } = await call(`projects/${project}/rulesets`, 'POST', {
        source: { files: [{ name: 'firestore.rules', content: rules }] },
    });
    await call(release, 'PATCH', { release: { name: release, rulesetName: name } });

    const after = await live();
    if (after.rulesetName !== name || !after.matches) throw new Error('Live rules do not match firestore.rules after deploying.');
    return { changed: true, ruleset: name, previous: before.rulesetName };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    const { FIREBASE_PROJECT: project, ACCESS_TOKEN: token } = process.env;
    if (!project || !token) throw new Error('FIREBASE_PROJECT and ACCESS_TOKEN are required.');
    const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
    const { changed, ruleset, previous } = await deployRules({ project, token, rules });
    console.log(changed ? `Deployed ${ruleset} (replaced ${previous}).` : `Already up to date (${ruleset}).`);
}
