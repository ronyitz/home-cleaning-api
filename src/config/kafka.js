const { Kafka } = require("kafkajs");

// All household activity goes to one topic. Consumers (feed, badges, ...) each read it with their own group.
const TOPIC = "household-events";

// When KAFKA_ENABLED is not "true" (tests, or any environment without Kafka), kafka is null,
// so the producer and the consumers just check `if (!kafka)` and do nothing.
const enabled = process.env.KAFKA_ENABLED === "true";

// Two ways to connect, chosen by which env vars are set:
// - local docker-compose: only KAFKA_BROKERS=localhost:9092, plain connection, no login.
// - Aiven (production): KAFKA_SASL_USERNAME/PASSWORD log in, and KAFKA_CA_CERT is Aiven's CA certificate,
//   so the encrypted (SSL) connection can check it really talks to Aiven.
function connectionOptions() {
  const options = {};

  if (process.env.KAFKA_SASL_USERNAME) {
    options.sasl = {
      mechanism: process.env.KAFKA_SASL_MECHANISM || "scram-sha-256",
      username: process.env.KAFKA_SASL_USERNAME,
      password: process.env.KAFKA_SASL_PASSWORD,
    };
  }

  if (process.env.KAFKA_CA_CERT) {
    // Env vars are often saved on one line, with "\n" written as two characters. Turn them back into newlines.
    options.ssl = { ca: [process.env.KAFKA_CA_CERT.replace(/\\n/g, "\n")] };
  }

  return options;
}

// One client shared by the producer and every consumer, like the shared Redis client.
const kafka = enabled
  ? new Kafka({
      clientId: "cleaning-api",
      brokers: process.env.KAFKA_BROKERS.split(","),
      ...connectionOptions(),
    })
  : null;

module.exports = { kafka, TOPIC };
