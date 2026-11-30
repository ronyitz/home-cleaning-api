const feedService = require("../services/feedService");

// GET /api/feed/:household?limit=...&before=...
async function getFeed(req, res) {
  const items = await feedService.getFeed(req.params.household, req.query.limit, req.query.before);
  res.status(200).json(items);
}

module.exports = { getFeed };
