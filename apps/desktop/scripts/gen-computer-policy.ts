// Writes the helper's computer-policy.json (docs/ARCHITECTURE.md §5.21) to stdout: the never list and the system combos from
// @shared/computer, so the helper's second line refuses exactly what main's guard refuses. Run by scripts/build-computer-helper.mjs as
// `node --import ./tools/ts-aliases.mjs scripts/gen-computer-policy.ts`; the output is sealed into the helper by its signature.
import { computerPolicyDocument } from '@shared/computer';

process.stdout.write(`${JSON.stringify(computerPolicyDocument(), null, 2)}\n`);
