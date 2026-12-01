import { readFileSync } from "node:fs";

const metadata = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  readonly name: string;
  readonly version: string;
};

export const KIKU_VERSION = metadata.version;
export const KIKU_PACKAGE_NAME = metadata.name;
