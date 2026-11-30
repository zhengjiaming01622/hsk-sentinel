// Compile the Day-1 contracts with solc-js into contracts/out/*.json
// Run: node scripts/compile_contracts.mjs   (needs: npm install --no-save solc)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import solc from 'solc';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const names = ['MockERC20', 'V3LiquidityHelper'];

const sources = {};
for (const n of names) {
  sources[`${n}.sol`] = {
    content: fs.readFileSync(path.join(root, 'contracts', `${n}.sol`), 'utf8'),
  };
}

const input = {
  language: 'Solidity',
  sources,
  settings: {
    optimizer: { enabled: true, runs: 200 },
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
  },
};

const out = JSON.parse(solc.compile(JSON.stringify(input)));
if (out.errors) {
  for (const e of out.errors) {
    console.log(e.severity.toUpperCase(), e.formattedMessage.trim());
    if (e.severity === 'error') process.exitCode = 1;
  }
}
if (process.exitCode) process.exit(1);

const outDir = path.join(root, 'contracts', 'out');
fs.mkdirSync(outDir, { recursive: true });
for (const n of names) {
  const c = out.contracts[`${n}.sol`][n];
  fs.writeFileSync(
    path.join(outDir, `${n}.json`),
    JSON.stringify({ abi: c.abi, bytecode: '0x' + c.evm.bytecode.object }, null, 2)
  );
  console.log(n, 'bytecode bytes:', c.evm.bytecode.object.length / 2);
}
console.log('compiled OK ->', outDir);
