const { randomUUID } = require("crypto");
const { kafka, TOPIC } = require("../config/kafka");
const logger = require("../config/logger");

let producer = null;

// Connects once at startup, like Mongo and Redis, so each event reuses the same connection.
// When Kafka is disabled (kafka is null), it does nothing and publishEvent returns right away.
async function connectProducer() {
  if (!kafka) return;
  producer = kafka.producer();
  await producer.connect();
  logger.info("connected to Kafka");
}

// Publishes one fact about what happened in a household.
// The key is the household id, so all events of one household land in the same partition, in order.
// Never throws: the action itself is already saved in Mongo, so a Kafka failure only means
// a missing feed item. That gap is what the Outbox pattern will close later.
async function publishEvent({ type, householdId, actor, data }) {
  if (!producer) return;

  const event = {
    eventId: randomUUID(),
    type,
    householdId: householdId.toString(),
    occurredAt: new Date().toISOString(),
    actor,
    data,
  };

  try {
    await producer.send({
      topic: TOPIC,
      messages: [{ key: event.householdId, value: JSON.stringify(event) }],
    });
  } catch (err) {
    logger.error({ err, eventType: type, eventId: event.eventId }, "failed to publish event");
  }
}

module.exports = { connectProducer, publishEvent };
