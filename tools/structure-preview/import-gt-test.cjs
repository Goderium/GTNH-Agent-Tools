"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const zlib = require("node:zlib");
const crypto = require("node:crypto");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "import-gt.js"), "utf8");
const api = vm.runInThisContext(source + "\ngtImport");
const norm = (model) =>
  model.boxes
    .map((b) => [...b.slice(0, 3), b[6], model.parts[b[7]].id, b[8]])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
const java = `// String[][] fake = {{"bad"}};
class M { static final String[][] one = {{"~A", " B"},{"C-", "+D"}};
String[][] other = new String[][] {{"Z"}};
void f(){ b.addShape("main", StructureUtility.transpose(one)); } }`;
assert.deepEqual(api.arrays(java), ["one", "other"]);
assert.deepEqual(api.arrays('{{"~"}}'), []);
assert.throws(() => api.text(java, "machine"), /多个/);
const a = api.text(java, "machine", { array: "one" });
assert.deepEqual(a.controller, [0, 0, 0]);
assert.deepEqual(a.boxes.find((b) => b[6] === "C").slice(0, 3), [0, -1, 0]);
assert.deepEqual(a.boxes.find((b) => b[6] === "A").slice(0, 3), [-1, 0, 0]);
assert.equal(a.materials["-"].air, true);
assert.equal(a.importNotes.length, 0);
assert.deepEqual(
  api
    .text('transpose(new String[][]{{"~A"},{" B"}})', "inline")
    .boxes.find((b) => b[6] === "B")
    .slice(0, 3),
  [-1, -1, 0],
);
assert.deepEqual(
  api
    .text(
      'class M { void f(){ b.addShape("m", StructureUtility.transpose(new String[][]{{"~A"},{" B"}})); } }',
      "inline",
    )
    .boxes.find((b) => b[6] === "B")
    .slice(0, 3),
  [-1, -1, 0],
);
assert.deepEqual(
  api
    .text(
      'class M { void f(){ b.addShape("m", new String[][]{new String[]{"~"},new String[]{"B"}}); } }',
      "inline",
    )
    .boxes.find((b) => b[6] === "B")
    .slice(0, 3),
  [0, 0, 1],
);
assert.deepEqual(
  api
    .text('{{"AB"}}', "x", { front: "east", offset: [1, 0, 0] })
    .boxes.find((b) => b[6] === "A")
    .slice(0, 3),
  [0, 0, 1],
);
assert.match(api.text('{{"A"}}', "x").importNotes.join(), /offset/);
assert.throws(() => api.text('{{"~"},{"~"}}', "x"), /多个/);
assert.throws(() => api.text('{{"~" + evil()}}', "x"), /表达式/);
assert.throws(() => api.text('{{"~"}}', "x", { offset: [1, 0, 0] }), /不一致/);
const direct = 'String[][] s={ {"~" , "A"}, {"B", "C"} }; b.addShape("m", s);';
assert.deepEqual(
  api
    .text(direct, "x")
    .boxes.find((b) => b[6] === "B")
    .slice(0, 3),
  [0, 0, 1],
);
assert.equal(api.text('{{"\\u0041"}}', "x").boxes[0][6], "A");
const coordinates = [];
for (const front of ["north", "south", "west", "east"])
  for (const order of ["bc", "cb"]) {
    const model = api.text('{{"~A", " B"},{"C-", "+D"}}', "x", { front, order });
    for (const b of model.boxes) coordinates.push([front, order, ...b.slice(0, 3), b[6]].join("|"));
  }
const textHash = crypto.createHash("sha256").update(coordinates.sort().join("\n"), "utf8").digest("hex");
function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}
function i32(n) {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n);
  return b;
}
function i16(n) {
  const b = Buffer.alloc(2);
  b.writeInt16BE(n);
  return b;
}
function record(x, y, z, m) {
  return Buffer.concat([i16(x), i16(y), i16(z), Buffer.from([m])]);
}
const star = Buffer.concat([
  Buffer.from("STAR"),
  u32(1),
  ...[-3, 8, -3, 3, 30, 6].map(i16),
  i32(4),
  record(0, 8, 6, 45),
  record(1, 20, 1, 1),
  record(2, 20, 1, 2 | 128),
  record(3, 20, 1, 3),
]);
const rings = Buffer.concat([
  Buffer.from("STRG"),
  u32(1),
  i32(1),
  record(1, 20, 1, 1),
  i32(1),
  record(2, 20, 1, 2),
  i32(1),
  record(3, 20, 1, 3),
]);
const full = api.binary(star, rings, "binary");
assert.equal(full.boxes.length, 4);
assert.deepEqual(full.controller, [0, 0, 0]);
assert.deepEqual(full.boxes.find((b) => b[6] === "B").slice(0, 3), [-1, 12, 5]);
assert.equal(full.boxes.find((b) => b[6] === "C")[8], 2);
assert(full.parts.some((p) => p.id === "main-ring-1"));
assert(full.parts.some((p) => p.id === "drone-ring-2"));
assert.match(api.binary(star, null, "star").importNotes.join(), /无法识别星环/);
assert.equal(api.binary(null, rings, "rings").boxes.length, 3);
assert.throws(() => api.binary(star, rings.subarray(0, rings.length - 1), "bad"), /不完整/);
const bad = Buffer.from(rings);
bad[bad.length - 1] = 5;
assert.throws(() => api.binary(star, bad, "bad"), /不一致/);
if (process.argv.length === 4) {
  const main = zlib.gunzipSync(fs.readFileSync(process.argv[2])),
    ring = zlib.gunzipSync(fs.readFileSync(process.argv[3]));
  const result = api.binary(main, ring, "actual");
  const count = result.boxes.reduce((a, b) => (a[b[8]]++, a), [0, 0, 0]);
  const rows = result.boxes
    .map((b) => [...b.slice(0, 3), b[6], result.parts[b[7]].id, b[8]].join("|"))
    .sort();
  const sha256 = crypto.createHash("sha256").update(rows.join("\n"), "utf8").digest("hex");
  console.log(
    JSON.stringify({
      actual: result.boxes.length,
      tiers: count.slice(1),
      parts: result.parts.map((p) => p.id),
      materials: Object.keys(result.materials).length,
      controller: result.controller,
      sha256,
    }),
  );
}
console.log("import-gt: synthetic tests passed; text sha256 " + textHash);
