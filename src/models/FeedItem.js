const mongoose = require("mongoose");

// One document per household event, ready to show in the feed.
// Written only by the feed consumer (src/consumers/feedConsumer.js), from events read from Kafka.
// Names are copied from the event, so the feed still makes sense after a task or room is renamed or deleted.
const FeedItemSchema = new mongoose.Schema({
  // The event's id. Unique, so reading the same event twice (after a consumer crash) can't create a duplicate.
  eventId: {
    type: String,
    required: true,
    unique: true,
  },
  household: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Household",
    required: true,
  },
  // The event type, e.g. "task.completed". The frontend builds the sentence from it.
  type: {
    type: String,
    required: true,
  },
  actorId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
  },
  actorName: {
    type: String,
  },
  // The task or room the event is about.
  objectName: {
    type: String,
  },
  roomName: {
    type: String,
  },
  // Anything specific to one event type, e.g. { taskCount: 2 } for room.created.
  extra: {
    type: mongoose.Schema.Types.Mixed,
  },
  // When it happened, not when the consumer wrote it.
  occurredAt: {
    type: Date,
    required: true,
  },
});

// The feed is read per household, newest first, with "show more" going further back in time.
FeedItemSchema.index({ household: 1, occurredAt: -1 });

module.exports = mongoose.model("FeedItem", FeedItemSchema);
