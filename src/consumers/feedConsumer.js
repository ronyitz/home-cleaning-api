const { kafka, TOPIC } = require("../config/kafka");
const FeedItem = require("../models/FeedItem");
const logger = require("../config/logger");

// Turns a raw event from Kafka into a feed item (the shape of the FeedItem model).
// Pure: no Kafka, no Mongo, so it is easy to test.
// Returns null for event types the feed doesn't show (yet), so an unknown type is skipped, not a crash.
function toFeedItem(event) {
  const base = {
    eventId: event.eventId,
    household: event.householdId,
    type: event.type,
    actorId: event.actor?.id,
    actorName: event.actor?.name,
    occurredAt: event.occurredAt,
  };

  switch (event.type) {
    case "task.completed":
      return { ...base, objectName: event.data.taskName, roomName: event.data.roomName };
    default:
      return null;
  }
}

// Reads household-events as the consumer group "feed" and writes one FeedItem per event.
// Kafka keeps the group's offset (bookmark) per partition: when eachMessage finishes, the offset moves on;
// when it throws, the offset stays and the same message is read again (at-least-once).
async function startFeedConsumer() {
  if (!kafka) return;

  const consumer = kafka.consumer({ groupId: "feed" });
  await consumer.connect();
  // fromBeginning only matters the first time, when the group has no offset yet:
  // then the feed starts from the oldest event instead of only new ones.
  await consumer.subscribe({ topic: TOPIC, fromBeginning: true });

  await consumer.run({
    eachMessage: async ({ partition, message }) => {
      let event;
      try {
        event = JSON.parse(message.value.toString());
      } catch (err) {
        // A message that can never be parsed (a "poison message") would block the partition forever
        // if we threw, because it would be retried again and again. Log where it is and skip it.
        logger.error({ err, partition, offset: message.offset }, "feed: invalid event, skipped");
        return;
      }

      const item = toFeedItem(event);
      if (!item) return;

      try {
        await FeedItem.create(item);
        logger.info({ eventId: event.eventId, type: event.type }, "feed item created");
      } catch (err) {
        // 11000 = duplicate eventId: this event was already written (read twice after a crash). Nothing to do.
        if (err.code === 11000) return;
        // The event itself is bad (e.g. a missing required field, or a householdId that isn't an ObjectId).
        // It would fail on every retry and block the partition, like an unparsable message. Log and skip.
        if (err.name === "ValidationError" || err.name === "CastError") {
          logger.error({ err, eventId: event.eventId, partition, offset: message.offset }, "feed: invalid feed item, skipped");
          return;
        }
        // Anything else (e.g. Mongo unavailable) is temporary: throw, so the offset stays and Kafka retries.
        throw err;
      }
    },
  });

  // consumer.run returns right away; the consumer keeps reading in the background.
  logger.info("feed consumer started");
}

module.exports = { startFeedConsumer, toFeedItem };
