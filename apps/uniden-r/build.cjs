const { execFileSync } = require('node:child_process');
const path = require('node:path');

execFileSync(process.execPath, [path.join(__dirname, 'build-wasm.cjs')], { stdio: 'inherit' });

async function build() {
  const { build: viteBuild } = await import('vite');
  await viteBuild({ root: __dirname, configFile: path.join(__dirname, 'vite.config.ts') });
  console.log(`Static assets: ${path.join(__dirname, 'dist')}`);
}

build().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
