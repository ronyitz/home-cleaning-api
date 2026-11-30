const feedService = require("../services/feedService");

// GET /api/feed/:household?limit=...&before=...&since=...
async function getFeed(req, res) {
  const { limit, before, since } = req.query;
  const items = await feedService.getFeed(req.params.household, limit, before, since);
  res.status(200).json(items);
}

module.exports = { getFeed };
