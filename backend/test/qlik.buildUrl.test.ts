import { describe, expect, it } from "vitest";
import { buildQlikWsUrl } from "../src/qlik.js";

describe("buildQlikWsUrl", () => {
  it("monta wss://host:port/app/ a partir de host e porta separados", () => {
    expect(buildQlikWsUrl({ host: "bi2.gruposolar.com.br", port: 4747 })).toBe(
      "wss://bi2.gruposolar.com.br:4747/app/"
    );
  });

  it("ignora um protocolo já embutido no host (não usar https:// no campo)", () => {
    expect(buildQlikWsUrl({ host: "https://bi2.gruposolar.com.br", port: 4747 })).toBe(
      "wss://bi2.gruposolar.com.br:4747/app/"
    );
    expect(buildQlikWsUrl({ host: "wss://bi2.gruposolar.com.br/", port: 4747 })).toBe(
      "wss://bi2.gruposolar.com.br:4747/app/"
    );
  });

  it("inclui o virtual proxy quando definido", () => {
    expect(buildQlikWsUrl({ host: "bi2.gruposolar.com.br", port: 4747, virtual_proxy: "vp" })).toBe(
      "wss://bi2.gruposolar.com.br:4747/vp/app/"
    );
  });
});
