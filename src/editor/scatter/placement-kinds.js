// Storefronts share a physical frontage plan. Public indoor services and
// destinations use their own measured indoor distributions instead.
const storefronts = new Set(
  'restaurant cafe fast_food bar pub ice_cream atm bank pharmacy supermarket convenience bakery clothes hairdresser bicycle books hardware'.split(
    ' ',
  ),
);
export const usesFrontage = (category) => storefronts.has(category);
