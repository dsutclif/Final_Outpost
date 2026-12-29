// Writes docs/concepts.generated.json (see concepts-lib.ts). Run after changing content or skin names.
import { writeFileSync } from "node:fs";
import { CONCEPTS_PATH, buildConcepts, renderConcepts } from "./concepts-lib.js";

writeFileSync(CONCEPTS_PATH, renderConcepts());
console.log(`wrote ${CONCEPTS_PATH} (${buildConcepts().length} concepts)`);
