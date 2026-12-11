// Everything both apps/server and apps/web need to agree on lives in this package.
// Both apps import the TypeScript source directly (no build step), so a change here
// is a compile error on both sides the moment shapes stop matching.
export * from "./auth";
export * from "./validation";
