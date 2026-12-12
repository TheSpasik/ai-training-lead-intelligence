/**
 * SORTING: Keep directory page sizes and default ordering separate from the discovery result
 * limit.
 */

// SORTING: The first rows-per-page option is selected on initial load.
export const PAGE_SIZES = [25, 50, 100];
// DISCOVERY: Offer saved-profile targets that match the backend discovery range.
export const SEARCH_LIMITS = [10, 25, 50, 100];
export const DEFAULT_SEARCH_LIMIT = 10;

export const DEFAULT_FILTERS = {
  search: "",
  priority: "all",
  callStatus: "all",
  order: "newest",
};
