import { prepareOracleLab } from "./lab.js";
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--grants-only"))
  throw Error("Gunakan seed Oracle atau --grants-only.");
const grantsOnly = args.length === 1;
await prepareOracleLab(process.env, { grantsOnly });
console.log(
  grantsOnly ? "Geran makmal Oracle selesai." : "Seed sintetik Oracle selesai.",
);
