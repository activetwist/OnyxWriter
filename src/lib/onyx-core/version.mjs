import packageMetadata from "../../../package.json" with { type: "json" };

export const ONYX_VERSION = String(packageMetadata.version);
