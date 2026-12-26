import fs from "fs";
import { buildCases } from "../eval/cases.mjs";
import { scoreCase } from "../eval/score.mjs";

const f = process.argv[2];
const r = JSON.parse(fs.readFileSync(f, "utf8"));
const cs = new Map(buildCases().map((c) => [c.id, c]));
let before = 0;
let after = 0;
for (const s of r.samples || []) {
  const c = cs.get(s.id);
  if (!c) {
    console.log("no case", s.id);
    continue;
  }
  const nw = scoreCase(c, s.scripts);
  before += s.score;
  after += nw.score;
  console.log(
    s.id.padEnd(18),
    "old",
    String(s.score).padStart(5),
    "new",
    String(nw.score).padStart(5),
    JSON.stringify(nw.breakdown),
    "|",
    (s.scripts || []).join(" / "),
  );
}
const n = (r.samples || []).length || 1;
console.log("avg old", (before / n).toFixed(1), "new", (after / n).toFixed(1), "n", n);

