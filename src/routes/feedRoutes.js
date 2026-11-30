const express = require("express");
const { getFeed } = require("../controllers/feedController");
const { requireSameHousehold } = require("../middleware/authorization");
const { validateFeedQuery } = require("../middleware/validation");

const router = express.Router();

/**
 * @swagger
 * /feed/{household}:
 *   get:
 *     summary: Get the household's activity feed, newest first
 *     description: >
 *       Items are written by the feed consumer from Kafka events (household-events topic).
 *       For "show more", send the occurredAt of the last item you have as `before`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: household
 *         required: true
 *         schema:
 *           type: string
 *         description: Must be the household of the logged-in user
 *       - in: query
 *         name: limit
 *         required: false
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 50
 *           default: 20
 *         description: How many items to return
 *       - in: query
 *         name: before
 *         required: false
 *         schema:
 *           type: string
 *           format: date-time
 *         description: Only items that happened before this time (the occurredAt of the last item already shown)
 *       - in: query
 *         name: since
 *         required: false
 *         schema:
 *           type: string
 *           format: date-time
 *         description: Only items that happened at or after this time (e.g. a week ago, for "the last week")
 *     responses:
 *       200:
 *         description: List of feed items (type, actorName, objectName, roomName, extra, occurredAt)
 *       401:
 *         description: Missing or invalid token
 *       403:
 *         description: Household of another user
 *       422:
 *         description: limit is not a whole number between 1 and 50, or before or since is not a valid date
 */
router.get("/:household", requireSameHousehold, validateFeedQuery, getFeed);

module.exports = router;
