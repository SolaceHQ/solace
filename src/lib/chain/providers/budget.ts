/**
 * Compute-unit budget for an optional provider. Calls are reserved BEFORE they are sent;
 * a call that does not fit the daily or monthly cap is never made. In-memory: per server
 * instance. Caps should leave headroom below the provider's free allowance for that reason.
 */
export class CuBudget {
  private day = "";
  private month = "";
  private dayUsed = 0;
  private monthUsed = 0;
  constructor(
    private readonly dailyCap: number,
    private readonly monthlyCap: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private roll() {
    const d = this.now().toISOString();
    if (d.slice(0, 10) !== this.day) {
      this.day = d.slice(0, 10);
      this.dayUsed = 0;
    }
    if (d.slice(0, 7) !== this.month) {
      this.month = d.slice(0, 7);
      this.monthUsed = 0;
    }
  }

  /** Reserve cu units. Returns false (and reserves nothing) when either cap would be exceeded. */
  reserve(cu: number): boolean {
    this.roll();
    if (this.dayUsed + cu > this.dailyCap || this.monthUsed + cu > this.monthlyCap) return false;
    this.dayUsed += cu;
    this.monthUsed += cu;
    return true;
  }

  snapshot() {
    this.roll();
    return { dayUsed: this.dayUsed, dailyCap: this.dailyCap, monthUsed: this.monthUsed, monthlyCap: this.monthlyCap };
  }
}

/** Alchemy compute-unit costs (https://www.alchemy.com/docs/reference/compute-unit-costs, 2026-11-28). */
export const ALCHEMY_CU: Record<string, number> = {
  alchemy_getAssetTransfers: 120,
  eth_call: 26,
  eth_getBalance: 20,
  eth_blockNumber: 10,
};
