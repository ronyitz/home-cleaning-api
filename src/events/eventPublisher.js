const { randomUUID } = require("crypto");
const { kafka, TOPIC } = require("../config/kafka");
const User = require("../models/User");
const logger = require("../config/logger");

let producer = null;

// Connects once at startup, like Mongo and Redis, so each event reuses the same connection.
// When Kafka is disabled (kafka is null), it does nothing and publishEvent returns right away.
// Safe to call again after a failed start: it connects only once, and `producer` is set only after
// the connection succeeded, so publishEvent never sends through a producer that never connected.
async function connectProducer() {
  if (!kafka || producer) return;
  const newProducer = kafka.producer();
  await newProducer.connect();
  producer = newProducer;
  logger.info("connected to Kafka");
}

// The token only carries the user's id, but the feed shows a name.
// Looked up here, not in the services, so it only runs when Kafka is on (not on Render or in tests).
async function getActor(actorId) {
  const user = await User.findById(actorId).select("firstName");
  return { id: actorId.toString(), name: user?.firstName };
}

// Publishes one fact about what happened in a household.
// Pass `actor` ({ id, name }) when the caller already has the user, or just `actorId` to look the name up.
// The key is the household id, so all events of one household land in the same partition, in order.
// Never throws: the action itself is already saved in Mongo, so a Kafka failure only means
// a missing feed item. That gap is what the Outbox pattern will close later.
async function publishEvent({ type, householdId, actor, actorId, data }) {
  if (!producer) return;

  const eventId = randomUUID();
  try {
    const event = {
      eventId,
      type,
      householdId: householdId.toString(),
      occurredAt: new Date().toISOString(),
      actor: actor ?? (await getActor(actorId)),
      data,
    };

    await producer.send({
      topic: TOPIC,
      messages: [{ key: event.householdId, value: JSON.stringify(event) }],
    });
  } catch (err) {
    logger.error({ err, eventType: type, eventId }, "failed to publish event");
  }
}

module.exports = { connectProducer, publishEvent };
