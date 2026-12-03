// The v0.1.0 package ships the Webpack adapter alongside its public entry point.
const adapter = new URL("./next-plugin.js", import.meta.resolve("@sakimyto/kiku"));
const { withKiku } = await import(adapter.href);

export default withKiku({}, { contentDir: "app", backend: "kiku-native" });
