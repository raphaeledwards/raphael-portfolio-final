// Runs firestore.rules and the admin seed against the Firestore emulator.
// Start with `npm run test:firestore`, which launches the emulator.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, deleteField, doc, getDoc, getDocs, increment, setDoc, setLogLevel, updateDoc } from 'firebase/firestore';
import { createServer } from 'vite';

setLogLevel('silent'); // denied writes are expected here

const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
const ADMIN_UID = rules.match(/request\.auth\.uid == '([^']+)'/)[1];

let env, guest, visitor, anonymous, admin;

before(async () => {
    env = await initializeTestEnvironment({ projectId: 'demo-portfolio', firestore: { rules } });
    const as = (uid, provider) => env.authenticatedContext(uid, { firebase: { sign_in_provider: provider } }).firestore();
    guest = env.unauthenticatedContext().firestore();
    visitor = as('visitor-1', 'google.com');
    anonymous = as('anon-1', 'anonymous');
    admin = as(ADMIN_UID, 'google.com');
});

beforeEach(async () => {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'projects/1'), { title: 'Project', reactionCount: 5 });
        await setDoc(doc(db, 'blogs/1'), { title: 'Post' });
        await setDoc(doc(db, 'expertise/auto_0'), { title: 'Area' });
        await setDoc(doc(db, 'source_code/file_0'), { title: 'App.jsx' });
        await setDoc(doc(db, 'chat_logs/1'), { userId: 'visitor-1', userQuery: 'Hi' });
    });
});

after(() => env?.cleanup());

const react = (db, path, by = 1) => updateDoc(doc(db, path), { reactionCount: increment(by) });

test('anyone can add one reaction to a project or post', async () => {
    await assertSucceeds(react(guest, 'projects/1'));
    await assertSucceeds(react(visitor, 'projects/1'));
    await assertSucceeds(react(guest, 'blogs/1')); // no counter yet
    assert.equal((await getDoc(doc(guest, 'projects/1'))).data().reactionCount, 7);
    assert.equal((await getDoc(doc(guest, 'blogs/1'))).data().reactionCount, 1);
});

test('a reaction can be undone, but never below zero', async () => {
    await assertSucceeds(react(guest, 'projects/1', -1));
    assert.equal((await getDoc(doc(guest, 'projects/1'))).data().reactionCount, 4);
    await assertFails(react(guest, 'blogs/1', -1)); // no counter yet
    await assertSucceeds(react(guest, 'blogs/1'));
    await assertSucceeds(react(guest, 'blogs/1', -1));
    await assertFails(react(guest, 'blogs/1', -1));
});

test('reactions cannot be used to change anything else', async () => {
    await assertFails(react(guest, 'projects/1', 100));
    await assertFails(react(guest, 'projects/1', -2));
    await assertFails(updateDoc(doc(guest, 'projects/1'), { reactionCount: deleteField() }));
    await assertFails(updateDoc(doc(guest, 'projects/1'), { reactionCount: 'lots' }));
    await assertFails(updateDoc(doc(visitor, 'projects/1'), { title: 'Hacked' }));
    await assertFails(updateDoc(doc(visitor, 'projects/1'), { title: 'Hacked', reactionCount: increment(1) }));
    await assertFails(react(guest, 'expertise/auto_0'));
    await assertFails(react(guest, 'projects/missing'));
});

test('only the admin can create or delete content', async () => {
    for (const db of [guest, visitor]) {
        await assertFails(setDoc(doc(db, 'blogs/99'), { title: 'Spam' }));
        await assertFails(deleteDoc(doc(db, 'blogs/1')));
    }
    await assertSucceeds(setDoc(doc(admin, 'blogs/99'), { title: 'New' }));
    await assertSucceeds(deleteDoc(doc(admin, 'blogs/99')));
});

test('content is public, but indexed source code needs a real sign-in', async () => {
    for (const path of ['projects', 'blogs', 'expertise']) await assertSucceeds(getDocs(collection(guest, path)));
    await assertFails(getDocs(collection(guest, 'source_code')));
    await assertFails(getDocs(collection(anonymous, 'source_code')));
    await assertSucceeds(getDocs(collection(visitor, 'source_code')));
});

test('visitors can log their own chats but only the admin can read them', async () => {
    const entry = { userId: 'visitor-1', userQuery: 'Hi', aiResponse: 'Hello', timestamp: new Date(), model: 'm', context: 'c' };
    await assertSucceeds(setDoc(doc(visitor, 'chat_logs/2'), entry));
    await assertFails(setDoc(doc(visitor, 'chat_logs/3'), { ...entry, userId: 'someone-else' }));
    await assertFails(setDoc(doc(visitor, 'chat_logs/4'), { ...entry, extra: 'field' }));
    await assertFails(setDoc(doc(guest, 'chat_logs/5'), entry));
    await assertFails(getDoc(doc(visitor, 'chat_logs/1')));
    await assertSucceeds(getDoc(doc(admin, 'chat_logs/1')));
});

test('seeding refreshes content and keeps reaction counts', async () => {
    // Load the real service through Vite (it uses ?raw imports), with
    // src/firebase.js swapped for the emulator's admin connection.
    globalThis.__testDb = admin;
    const vite = await createServer({
        configFile: false,
        logLevel: 'error',
        appType: 'custom',
        server: { middlewareMode: true, ws: false },
        optimizeDeps: { noDiscovery: true },
        plugins: [{
            name: 'emulator-firebase',
            enforce: 'pre',
            resolveId: (id) => (id === '../firebase' ? '\0emulator-firebase' : null),
            load: (id) => (id === '\0emulator-firebase'
                ? 'export const db = globalThis.__testDb; export const auth = null; export const getAppCheckHeader = async () => ({});'
                : null),
        }],
    });
    try {
        const { seedDatabase } = await vite.ssrLoadModule('/src/services/contentService.js');
        await updateDoc(doc(admin, 'projects/1'), { embedding: [1, 2] });
        const written = await seedDatabase();
        assert.ok(written > 0);

        const project = (await getDoc(doc(admin, 'projects/1'))).data();
        assert.equal(project.reactionCount, 5);
        assert.notEqual(project.title, 'Project');
        assert.equal(project.embedding, undefined, 'stale embeddings are cleared');
        assert.equal((await getDoc(doc(admin, 'blogs/1'))).data().reactionCount, undefined);
    } finally {
        await vite.close();
        delete globalThis.__testDb;
    }
});
