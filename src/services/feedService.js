const FeedItem = require("../models/FeedItem");

const DEFAULT_LIMIT = 20;

// Returns the household's feed, newest first.
// `before` is the occurredAt of the last item the client already shows, so "show more"
// continues from there (cursor pagination): new items at the top don't shift what comes next.
// `since` keeps only items from that time on, for "show the last week" style periods.
// Both can be sent together: "show more" inside a period.
async function getFeed(householdId, limit, before, since) {
    const filter = { household: householdId };
    if (before || since) {
        filter.occurredAt = {};
        if (before) filter.occurredAt.$lt = new Date(before);
        if (since) filter.occurredAt.$gte = new Date(since);
    }
    return FeedItem.find(filter).sort({ occurredAt: -1 }).limit(Number(limit) || DEFAULT_LIMIT);
}

module.exports = { getFeed };
