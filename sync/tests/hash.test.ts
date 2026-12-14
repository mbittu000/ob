import { describe, expect, it } from "vitest";
import {
  base64ToUint8,
  computeGitBlobSha,
  isTextFile,
  uint8ToBase64,
  utf8Decode,
  utf8Encode,
} from "../src/utils/hash";

describe("hash & encoding utilities", () => {
  it("computes standard Git blob SHA-1 matching git hash-object", async () => {
    // Known git hash-object for "hello world\n":
    // printf "hello world\n" | git hash-object --stdin -> 3b18e512dba79e4c8300dd08aeb37f8e728b8dad
    const sha = await computeGitBlobSha(utf8Encode("hello world\n"));
    expect(sha).toBe("3b18e512dba79e4c8300dd08aeb37f8e728b8dad");
  });

  it("computes empty Git blob SHA-1", async () => {
    // e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
    const sha = await computeGitBlobSha(new Uint8Array(0));
    expect(sha).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
  });

  it("round-trips base64 for binary and UTF-8 bytes", () => {
    const bytes = new Uint8Array([0, 1, 2, 127, 128, 255]);
    const b64 = uint8ToBase64(bytes);
    expect(base64ToUint8(b64)).toEqual(bytes);

    const text = "Obsidian Sync 🚀 Notes & Plugins";
    expect(utf8Decode(base64ToUint8(uint8ToBase64(utf8Encode(text))))).toBe(
      text
    );
  });

  it("identifies text vs binary files", () => {
    expect(isTextFile("Notes/Daily.md")).toBe(true);
    expect(isTextFile(".obsidian/plugins/my-plugin/data.json")).toBe(true);
    expect(isTextFile(".syncignore")).toBe(true);
    expect(isTextFile("Attachments/photo.png")).toBe(false);
    expect(isTextFile("Docs/manual.pdf")).toBe(false);
  });
});
