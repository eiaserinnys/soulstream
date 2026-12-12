const path = require('node:path');
const repoRoot = path.resolve(__dirname, '../..');
module.exports = [
  'packages/soul-ui/src/cards',
  'packages/soul-ui/src/lib',
  'packages/soul-ui/src/shared',
  'packages/wire-schema/src',
  'packages/search-contract/src',
  'packages/chat-ui',
  'packages/i18n/src',
].map((dir) => path.join(repoRoot, dir));
