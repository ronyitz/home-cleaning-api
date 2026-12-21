const mongoose = require("mongoose");

const TaskSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
    },
    room: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Room",
      required: true,
    },
    // "once" tasks are deleted when completed, so only recurring tasks need a frequency.
    type: {
      type: String,
      enum: ["recurring", "once"],
      default: "recurring",
    },
    frequency: {
      type: Number,
      // A regular function (not an arrow) so `this` is the task document.
      required: function func_isRecurring() {
        return this.type !== "once";
      },
      min: 1,
    },
    lastCompletedAt: {
      type: Date,
    },
    nextDueAt: {
      type: Date,
    },
    status: {
      type: String,
      enum: ["good", "middle", "bad"],
    },
    note: {
      type: String,
    },
  },
  { timestamps: true }
);

TaskSchema.index({ room: 1, name: 1 }, { unique: true });

module.exports = mongoose.model("Task", TaskSchema);
