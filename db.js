import dotenv from 'dotenv';
dotenv.config({ override: true }); // override empty system env vars
import { connectDB }  from './src/db/client.js';
import { Review }     from './src/db/models.js';
import { chunkDiff }  from './src/review/chunker.js';
import { reviewChunk } from './src/review/claude.js';

// ── Mock PR metadata ──────────────────────────────────────────────────────────
const PR = {
  repoFullName: 'test/demo-repo',
  prNumber:     99,
  headSha:      'test001',
  title:        'feat: add user login endpoint',
};

// ── Mock diff with intentional issues ────────────────────────────────────────
// Mimics the output of fetchPRFiles() / parsePatch()
const mockFiles = [
  {
    path:      'src/auth/login.js',
    status:    'modified',
    additions: 18,
    deletions: 2,
    hunks: [
      {
        header: '@@ -1,5 +1,10 @@',
        changes: [
          { type: 'context', content: ' const express = require(\'express\');', newLine: 1 },
          { type: 'context', content: ' const db      = require(\'../db\');',    newLine: 2 },
          { type: 'context', content: ' const router  = express.Router();',    newLine: 3 },
          { type: 'add',     content: '+const jwt     = require(\'jsonwebtoken\');', line: 4 },
          { type: 'add',     content: '+const SECRET   = \'mysecret123\';',      line: 5 },  // hardcoded secret
          { type: 'add',     content: '+',                                       line: 6 },
          { type: 'add',     content: '+router.post(\'/login\', async (req, res) => {', line: 7 },
          { type: 'add',     content: '+  const { username, password } = req.body;',   line: 8 },
          { type: 'add',     content: '+  const sql = `SELECT * FROM users WHERE username = \'${username}\'`;', line: 9 }, // SQL injection
          { type: 'add',     content: '+  const user = db.querySync(sql);',             line: 10 }, // blocking sync + no await
          { type: 'add',     content: '+  if (user.password === password) {',           line: 11 }, // plaintext password compare
          { type: 'add',     content: '+    const token = jwt.sign({ id: user.id }, SECRET);', line: 12 },
          { type: 'add',     content: '+    res.json({ token });',                       line: 13 },
          { type: 'add',     content: '+  } else {',                                    line: 14 },
          { type: 'add',     content: '+    res.status(401).json({ error: \'Unauthorized\' });', line: 15 },
          { type: 'add',     content: '+  }',                                           line: 16 },
          { type: 'add',     content: '+});',                                           line: 17 },
          { type: 'add',     content: '+',                                              line: 18 },
          { type: 'add',     content: '+module.exports = router;',                      line: 19 },
        ],
      },
    ],
  },
  {
    path:      'src/utils/cache.js',
    status:    'added',
    additions: 10,
    deletions: 0,
    hunks: [
      {
        header: '@@ -0,0 +1,10 @@',
        changes: [
          { type: 'add', content: '+const cache = {};',                              line: 1 },
          { type: 'add', content: '+',                                               line: 2 },
          { type: 'add', content: '+function get(key) {',                            line: 3 },
          { type: 'add', content: '+  return cache[key];',                           line: 4 }, // no TTL / expiry
          { type: 'add', content: '+}',                                              line: 5 },
          { type: 'add', content: '+',                                               line: 6 },
          { type: 'add', content: '+function set(key, value) {',                     line: 7 },
          { type: 'add', content: '+  cache[key] = value;',                          line: 8 }, // unbounded memory growth
          { type: 'add', content: '+}',                                              line: 9 },
          { type: 'add', content: '+module.exports = { get, set };',                 line: 10 },
        ],
      },
    ],
  },
];

// ── Main ──────────────────────────────────────────────────────────────────────
await connectDB();

// Clean up any previous test run
await Review.deleteOne({ repoFullName: PR.repoFullName, prNumber: PR.prNumber });

console.log('\n🔍  Chunking diff...');
const chunks = chunkDiff(mockFiles);
console.log(`    ${chunks.length} chunk(s), ${mockFiles.length} file(s)\n`);

const allComments = [];
const summaries   = [];

for (let i = 0; i < chunks.length; i++) {
  console.log(`🤖  Calling Claude (chunk ${i + 1}/${chunks.length})...`);
  const result = await reviewChunk(chunks[i], PR.title);
  allComments.push(...result.comments);
  if (result.summary) summaries.push(result.summary);
  console.log(`    → ${result.comments.length} comment(s) returned\n`);
}

// ── Print results ─────────────────────────────────────────────────────────────
const SEV = { critical: '🔴', warning: '🟡', info: '🔵' };

console.log('─'.repeat(60));
console.log(`📋  Summary\n`);
console.log(summaries.join('\n\n') || '(none)');
console.log('\n' + '─'.repeat(60));
console.log(`💬  Comments (${allComments.length} total)\n`);

for (const c of allComments) {
  console.log(`${SEV[c.severity] ?? '⚪'} [${c.severity}/${c.category}]  ${c.path}:${c.line}`);
  console.log(`   ${c.body}\n`);
}

// ── Save to MongoDB ───────────────────────────────────────────────────────────
const saved = await Review.create({
  ...PR,
  comments: allComments.map(({ path, line, side, category, severity, body }) => ({
    path, line, side, category, severity, body,
  })),
});

console.log('─'.repeat(60));
console.log(`✅  Saved to MongoDB — id: ${saved._id}`);
console.log(`    Open: http://localhost:3000/review/${saved._id}\n`);

process.exit(0);
