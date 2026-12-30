/** Published prices, US dollars. Taxes come on top. */
export const BUNNY_PRICES = {
  checkedOn: "2026-12-30",
  sources: [
    "https://docs.bunny.net/storage/pricing",
    "https://docs.bunny.net/cdn/pricing",
  ],
  storagePerGbMonth: 0.01,
  deliveryPerGb: 0.01,
  monthlyMinimum: 1,
};

export function describeCosts(
  streamBytes: number,
  highBytes: number,
  viewers: number,
): string[] {
  const dollars = (amount: number) =>
    amount < 0.01 ? "less than $0.01" : `about $${amount.toFixed(2)}`;
  const storage = (streamBytes / 1e9) * BUNNY_PRICES.storagePerGbMonth;
  const perViewer = (highBytes / 1e9) * BUNNY_PRICES.deliveryPerGb;
  return [
    `Bunny storage: ${dollars(storage)} a month (one region, $${BUNNY_PRICES.storagePerGbMonth}/GB).`,
    `Bunny delivery: ${dollars(perViewer)} per viewer, ${dollars(perViewer * viewers)} for ${viewers} viewers (Europe and North America, $${BUNNY_PRICES.deliveryPerGb}/GB).`,
    `Bunny bills at least $${BUNNY_PRICES.monthlyMinimum} a month in total. Prices of ${BUNNY_PRICES.checkedOn}: ${BUNNY_PRICES.sources.join(" and ")}`,
  ];
}
