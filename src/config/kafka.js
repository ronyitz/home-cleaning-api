const { Kafka } = require("kafkajs");

// All household activity goes to one topic. Consumers (feed, badges, ...) each read it with their own group.
const TOPIC = "household-events";

// Kafka runs only locally for now. When KAFKA_ENABLED is not "true" (Render, tests), kafka is null,
// so the producer and the consumers just check `if (!kafka)` and do nothing.
const enabled = process.env.KAFKA_ENABLED === "true";

// One client shared by the producer and every consumer, like the shared Redis client.
const kafka = enabled
  ? new Kafka({
      clientId: "cleaning-api",
      brokers: process.env.KAFKA_BROKERS.split(","),
    })
  : null;

module.exports = { kafka, TOPIC };
