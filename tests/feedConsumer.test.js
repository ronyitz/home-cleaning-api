// toFeedItem is pure (no Kafka, no Mongo), so these tests only build events and check the result.
const { toFeedItem } = require("../src/consumers/feedConsumer");

// Builds a task event like publishTaskEvent does, with the given extra fields in data.
function func_taskEvent(type, data = {}) {
  return {
    eventId: "event-1",
    householdId: "6b28f4f7253c60c280575a0e",
    type,
    actor: { id: "6b28f4f7253c60c280575a0d", name: "Test" },
    occurredAt: "2026-12-21T10:00:00.000Z",
    data: { taskId: "t1", taskName: "Hang a shelf", roomId: "r1", roomName: "Living room", ...data },
  };
}

describe("toFeedItem (task events)", () => {
  it("should keep the task type and due date of a one-time task in extra", () => {
    for (const type of ["task.created", "task.completed"]) {
      const item = toFeedItem(func_taskEvent(type, { taskType: "once", dueDate: "2026-12-25T00:00:00.000Z" }));
      expect(item.type).toBe(type);
      expect(item.objectName).toBe("Hang a shelf");
      expect(item.roomName).toBe("Living room");
      expect(item.extra).toEqual({ taskType: "once", dueDate: "2026-12-25T00:00:00.000Z" });
    }
  });

  it("should keep only the task type of a recurring task", () => {
    const item = toFeedItem(func_taskEvent("task.completed", { taskType: "recurring" }));
    expect(item.extra).toEqual({ taskType: "recurring" });
  });

  // Events already in Kafka from before this change have no taskType.
  it("should leave extra out for an old event without taskType", () => {
    const item = toFeedItem(func_taskEvent("task.completed"));
    expect(item.extra).toBeUndefined();
    expect(item.objectName).toBe("Hang a shelf");
  });
});
