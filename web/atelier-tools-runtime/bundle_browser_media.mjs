import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";

const bundle = await rolldown({
    input: fileURLToPath(new URL("./browser-media.ts", import.meta.url)),
    platform: "browser",
    treeshake: {
        moduleSideEffects(id) {
            return !id.endsWith("/src/services/api/resources.ts");
        },
    },
});
try {
    await bundle.write({ format: "esm", file: process.argv[2] });
} finally {
    await bundle.close();
}
