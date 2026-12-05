'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../Редактор-баз-DipTrace-XML.html'), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
scripts.forEach(source => new vm.Script(source));
const core = scripts[0].split('const S3 =')[0];
const save = html.slice(html.indexOf('async function ensureWrite'), html.indexOf('async function offerCopy'));
const {DT, FSX, XR, writeWithBackup} = vm.runInNewContext(core + save + '\n;({DT,FSX,XR,writeWithBackup})', {
  TextDecoder, TextEncoder, Uint8Array, Blob, crypto: require('node:crypto').webcrypto
});

async function testSave() {
  let disk = new Blob(['initial']), staged;
  const handle = {
    queryPermission: async () => 'granted', getFile: async () => disk,
    createWritable: async () => ({
      write: async blob => { staged = blob; }, close: async () => { disk = staged; }, abort: async () => {}
    })
  };
  const entry = {handle, baseline:'initial', root:{handle:{}}, rel:'test.libxml'};
  const backups = [];
  FSX.backup = async (root, rel, bytes) => { backups.push(Buffer.from(bytes).toString()); return 'backup'; };
  const secondWindow = {...entry};
  await writeWithBackup(entry, 'edited');
  await assert.rejects(() => writeWithBackup(secondWindow, 'stale'), /изменился/);
  assert.deepEqual(backups, ['initial']);
  FSX.backup = async () => { throw Error('disk full'); };
  await assert.rejects(() => writeWithBackup(entry, 'lost'), /disk full/);
  assert.equal(await disk.text(), 'edited');
}

async function testBackup() {
  const files = new Map();
  const directory = {
    getDirectoryHandle: async () => directory,
    async getFileHandle(name, {create} = {}) {
      if (!files.has(name) && !create) throw Object.assign(Error(), {name:'NotFoundError'});
      return {
        createWritable: async () => ({write: async bytes => files.set(name,new Blob([bytes])), close: async () => {}}),
        getFile: async () => files.get(name)
      };
    }
  };
  const root = {handle:directory, win:'test'};
  const names = await Promise.all([1,2].map(n => FSX.backup(root,'same.libxml',new Uint8Array([n]))));
  assert.notEqual(...names);
  assert.equal(files.size,2);
}
function exercise(src) {
  const lib = DT.load(src);
  assert.equal(DT.build(lib), src);
  const row = lib.rows[0];
  const key = lib.kind === 'e' ? 'Value' : 'Pattern';
  const previous = row.d[key];
  const unique = 'ReviewTestValue123';
  DT.setVal(row,key,unique);
  const edited = DT.build(lib);
  const reopened = DT.load(edited);
  assert.equal(reopened.rows[0].d[key],unique);
  DT.setVal(reopened.rows[0],key,previous);
  // A previously absent field may acquire an explicit empty element.
  if (previous) assert.ok(DT.build(reopened).replace(/>\s+</g,'><') === src.replace(/>\s+</g,'><'), 'Unrelated XML content changed');
  assert.equal(reopened.rows.length,lib.rows.length);
  assert.deepEqual(reopened.rows.map(r => r.style), lib.rows.map(r => r.style));
}
(async () => {
  await testBackup();
  await testSave();
  exercise('<Library Type="DipTrace-ComponentLibrary"><Components><Component Id="0"><Part RefDes="R"><Name>R</Name><Value>1k</Value></Part></Component></Components></Library>');
  for (const file of process.argv.slice(2)) {
    const src = FSX.decode(fs.readFileSync(file));
    if (/\.(eli|lib)xml$/i.test(file)) exercise(src);
    else assert.ok(XR.parseProject(src).items.length);
  }
  console.log('Save checks passed; input files:',process.argv.length-2);
})().catch(error => {console.error(error.message.slice(0,400));process.exitCode=1;});
