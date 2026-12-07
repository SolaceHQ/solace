import { describe, expect, it } from "vitest";
import { identify } from "./identify";
import { claimsAbout, directoryByRef } from "./directory";

describe("identify", () => {
  it.each([
    ["0xF965596B6b9e76Ec08c2DD2147AC88f72E9eBA4a", "evm-address", "0xf965596b6b9e76ec08c2dd2147ac88f72e9eba4a"],
    ["0x026507179d0d5dbddf89ffe9693683e7247fc22982ef01a14337881cbdd543ac", "evm-tx", "0x026507179d0d5dbddf89ffe9693683e7247fc22982ef01a14337881cbdd543ac"],
    ["erc8004:26287", "erc8004-agent", "eip155:4663:0x8004a169fb4a3325136eb29fa0ceb6d2e539a432:26287"],
    ["ERC-8004 #26287", "erc8004-agent", "eip155:4663:0x8004a169fb4a3325136eb29fa0ceb6d2e539a432:26287"],
    ["eip155:46630:0x8004A818BFB912233c491871b3d84c89A494BD9e:7", "erc8004-agent", "eip155:46630:0x8004a818bfb912233c491871b3d84c89a494bd9e:7"],
    ["nomad:nomad-ai", "directory", "nomad:nomad-ai"],
    ["RUSHR:NOMAD_AI", "directory", "nomad:nomad-ai"],
    ["https://www.thenomad.website/ai", "directory", "nomad:nomad-ai"],
    ["https://robinhoodchain.blockscout.com/address/0xF965596B6b9e76Ec08c2DD2147AC88f72E9eBA4a", "evm-address", "0xf965596b6b9e76ec08c2dd2147ac88f72e9eba4a"],
    ["run_01HXYZ", "workspace-ref", "run_01HXYZ"],
    ["nomad:agent:14", "nomad-agent", "eip155:4663:0x3f122ea365e4b6b576d859fdf70b17080290bb4f:14"],
    ["Nomad:Agent:#5", "nomad-agent", "eip155:4663:0x3f122ea365e4b6b576d859fdf70b17080290bb4f:5"],
    ["eip155:4663:0x3F122eA365e4B6b576d859FdF70b17080290bB4F:3", "nomad-agent", "eip155:4663:0x3f122ea365e4b6b576d859fdf70b17080290bb4f:3"],
  ])("%s → %s", (input, kind, value) => {
    expect(identify(input)).toMatchObject({ kind, value });
  });

  it("refuses what it cannot resolve, with a reason, and never fetches arbitrary URLs", () => {
    expect(identify("")).toMatchObject({ kind: "unrecognised" });
    expect(identify("hello world!")).toMatchObject({ kind: "unrecognised" });
    expect(identify("https://example.com/agent")).toMatchObject({ kind: "unsupported" });
    expect(identify("http://169.254.169.254/latest/meta-data")).toMatchObject({ kind: "unsupported" });
    expect(identify("eip155:1:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432:1").reason).toMatch(/chain 1 are not supported/);
  });

  it("Nomad agent tokens are recognised by token id, never by name, and the directory entry stays separate", () => {
    expect(identify("nomad:agent:0")).toMatchObject({ kind: "unrecognised" });
    expect(identify("nomad:agent:14")).toMatchObject({ network: "mainnet", agentId: "14", registry: "0x3f122ea365e4b6b576d859fdf70b17080290bb4f" });
    expect(identify("nomad:nomad-ai").kind).toBe("directory");
    expect(identify("Alpha").kind).not.toBe("nomad-agent");
  });

  it("a name alone never resolves to a directory agent", () => {
    expect(identify("Nomad AI").kind).toBe("unrecognised");
    expect(identify("nomad-ai").kind).toBe("workspace-ref"); // only the explicit <platform>:<agent> form is a directory reference
    expect(directoryByRef("nomad ai")).toBeNull();
  });

  it("directory claims are cited and found by exact value", () => {
    const [c] = claimsAbout("wallet", "0xF965596B6b9e76Ec08c2DD2147AC88f72E9eBA4a");
    expect(c.claim).toMatchObject({ source: "https://www.thenomad.website/docs/nomad-ai", readOn: "2026-12-05" });
    expect(claimsAbout("erc8004", "26287")).toHaveLength(1);
    expect(claimsAbout("wallet", "0x0000000000000000000000000000000000000001")).toHaveLength(0);
  });
});
