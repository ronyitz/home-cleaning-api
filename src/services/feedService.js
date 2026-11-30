const FeedItem = require("../models/FeedItem");

const DEFAULT_LIMIT = 20;

// Returns the household's feed, newest first.
// `before` is the occurredAt of the last item the client already shows, so "show more"
// continues from there (cursor pagination): new items at the top don't shift what comes next.
async function getFeed(householdId, limit, before) {
    const filter = { household: householdId };
    if (before) {
        filter.occurredAt = { $lt: new Date(before) };
    }
    return FeedItem.find(filter).sort({ occurredAt: -1 }).limit(Number(limit) || DEFAULT_LIMIT);
}

module.exports = { getFeed };
