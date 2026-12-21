const { publishEvent } = require("./eventPublisher");

// Every event type in one place, so the producers (services) and the consumers use the same names.
const EVENT_TYPES = {
  TASK_COMPLETED: "task.completed",
  TASK_CREATED: "task.created",
  TASK_DELETED: "task.deleted",
  ROOM_CREATED: "room.created",
  ROOM_DELETED: "room.deleted",
};

// All task events carry the same data, built once here.
// Pass `actor` ({ id, name }) when the caller already has the user, or `actorId` to look the name up.
function publishTaskEvent(type, { task, room, actor, actorId }) {
  return publishEvent({
    type,
    householdId: room.household,
    actor,
    actorId,
    data: {
      taskId: task._id.toString(),
      taskName: task.name,
      roomId: room._id.toString(),
      roomName: room.name,
      taskType: task.type,
      // Only a one-time task has a due date worth showing; undefined is left out of the JSON.
      dueDate: task.type === "once" ? task.nextDueAt : undefined,
    },
  });
}

// All room events carry the room and how many tasks came or went with it
// (one event for the room, not one task event per task).
function publishRoomEvent(type, { room, taskCount, actorId }) {
  return publishEvent({
    type,
    householdId: room.household,
    actorId,
    data: { roomId: room._id.toString(), roomName: room.name, taskCount },
  });
}

module.exports = { EVENT_TYPES, publishTaskEvent, publishRoomEvent };
