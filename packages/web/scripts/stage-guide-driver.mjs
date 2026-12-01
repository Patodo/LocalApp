import { copyFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

const require = createRequire(import.meta.url);
const installed = require.resolve("driver.js/headless");
const target = new URL("../public/home/driver-headless.mjs", import.meta.url);
copyFileSync(installed.replace(/\.cjs$/, ".mjs"), target);
copyFileSync(resolve(dirname(installed), "..", "license"), new URL("../public/home/driver-headless.LICENSE.txt", import.meta.url));
