// 对拍入口：只做 re-export，方便 esbuild 打成一个包给 node 跑。
export { predictType } from "../src/core/typeClf";
export { predictAffect, signalVector } from "../src/core/affectClf";
export { grams, vectorize } from "../src/core/text";
export { analyze, judge } from "../src/core/judge";
export { detectType, features, norm } from "../src/core/detectors";
export { extract, temperature } from "../src/core/signals";
export { detect as intentDetect, directive as intentDirective } from "../src/core/intent";
export { detect as subtextDetect, MOVES as SUBTEXT_MOVES } from "../src/core/subtext";
export { assemble, judgmentBlock, nextStep, gateSummary } from "../src/core/render";
export { applySubtext } from "../src/core/controls";
export { buildPrompt } from "../src/core/prompt";
export { search as knowledgeSearch, tokens as knowledgeTokens } from "../src/core/knowledge";
export { whitelist, allowed, kEvidence, audit, projectSelected, stateLine, PRINCIPLE_SAMPLE } from "../src/core/policy";
export { prepare } from "../src/core/prepare";
export { route } from "../src/core/route";
export { search as mentorSearch, bigrams } from "../src/core/mentor";
export { extractFacts } from "../src/core/facts";
