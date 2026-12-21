const mongoose = require("mongoose");
const ApiError = require("../utils/ApiError");
const ROOM_TYPES = require("../constants/roomTypes");

const ROOM_TYPE_VALUES = ROOM_TYPES.map((t) => t.value);
const TASK_STATUS_VALUES = ["good", "middle", "bad"];
const TASK_TYPE_VALUES = ["recurring", "once"];

function validateRoom(req, res, next) {
  const { name, type } = req.body;

  if (!name || typeof name !== "string") {
    throw new ApiError(422, "name is required and must be a string");
  }

  if (!name.trim()) {
    throw new ApiError(422, "name cannot be empty");
  }

  if (!type || typeof type !== "string") {
    throw new ApiError(422, "type is required and must be a string");
  }

  if (type !== undefined && !ROOM_TYPE_VALUES.includes(type)) {
    throw new ApiError(422, `type must be one of: ${ROOM_TYPE_VALUES.join(", ")}`);
  }

  next();
}

function validateCreateTask(req, res, next) {
  const { name, room, frequency, lastCompletedAt, status, type, dueDate } = req.body;

  if (!name || typeof name !== "string" || !name.trim()) {
    throw new ApiError(422, "name is required and must be a non-empty string");
  }

  if (!room || !mongoose.Types.ObjectId.isValid(room)) {
    throw new ApiError(422, "room is required and must be a valid id");
  }

  if (type !== undefined && !TASK_TYPE_VALUES.includes(type)) {
    throw new ApiError(422, `type must be one of: ${TASK_TYPE_VALUES.join(", ")}`);
  }

  // A one-time task has a due date instead of a frequency.
  // status and lastCompletedAt only compute a recurring task's next due date, so they are rejected too.
  if (type === "once") {
    if (frequency !== undefined || status !== undefined || lastCompletedAt !== undefined) {
      throw new ApiError(422, "frequency, status and lastCompletedAt are not allowed for a one-time task");
    }
    if (typeof dueDate !== "string" || isNaN(new Date(dueDate).getTime())) {
      throw new ApiError(422, "dueDate is required for a one-time task and must be a valid date");
    }
  } else if (typeof frequency !== "number" || frequency < 1) {
    throw new ApiError(422, "frequency is required and must be a number >= 1");
  }

  if (status && !TASK_STATUS_VALUES.includes(status)) {
    throw new ApiError(422, `status must be one of: ${TASK_STATUS_VALUES.join(", ")}`);
  }

  if (lastCompletedAt !== undefined && (typeof lastCompletedAt !== "string" || isNaN(new Date(lastCompletedAt).getTime()))) {
    throw new ApiError(422, "lastCompletedAt must be a valid date");
  }

  next();
}

function validateUpdateTask(req, res, next) {
  const { name, frequency, lastCompletedAt, type, dueDate } = req.body;

  if (!name || typeof name !== "string" || !name.trim()) {
    throw new ApiError(422, "name is required and must be a non-empty string");
  }

  // Only the shape of what was sent is checked here. Which fields fit the task depends on
  // its type in the DB, so updateTask checks that after loading the task.
  if (frequency !== undefined && (typeof frequency !== "number" || frequency < 1)) {
    throw new ApiError(422, "frequency is required and must be a number >= 1");
  }

  if (type !== undefined && !TASK_TYPE_VALUES.includes(type)) {
    throw new ApiError(422, `type must be one of: ${TASK_TYPE_VALUES.join(", ")}`);
  }

  if (dueDate !== undefined && (typeof dueDate !== "string" || isNaN(new Date(dueDate).getTime()))) {
    throw new ApiError(422, "dueDate must be a valid date");
  }

  if (lastCompletedAt !== undefined && (typeof lastCompletedAt !== "string" || isNaN(new Date(lastCompletedAt).getTime()))) {
    throw new ApiError(422, "lastCompletedAt must be a valid date");
  }

  next();
}

function validateSubscription(req, res, next) {
  const { endpoint, keys } = req.body;

  if (!endpoint || typeof endpoint !== "string" || !endpoint.startsWith("https://")) {
    throw new ApiError(422, "endpoint is required and must be a non-empty string and real endpoint");
  }

  if (!keys || typeof keys !== "object" || !keys.p256dh || typeof keys.p256dh !== "string" || !keys.p256dh.trim() || !keys.auth || typeof keys.auth !== "string" || !keys.auth.trim()) {
    throw new ApiError(422, "keys is required and must be a non-empty Object");
  }

  next();
}

function validateDeleteSubscription(req, res, next) {
  const { endpoint } = req.body;

  if (!endpoint || typeof endpoint !== "string" || !endpoint.startsWith("https://")) {
    throw new ApiError(422, "endpoint is required and must be a non-empty string and real endpoint");
  }

  next();
}


function validateObjectIdParam(paramName) {
  return function (req, res, next) {
    if (!mongoose.Types.ObjectId.isValid(req.params[paramName])) {
      throw new ApiError(422, `${paramName} must be a valid id`);
    }
    next();
  };
}

function validateReorderRooms(req, res, next) {
  const roomIds = req.body;
  if (!roomIds || !Array.isArray(roomIds) || !roomIds.length || !roomIds.every((id) => mongoose.Types.ObjectId.isValid(id)) || new Set(roomIds).size !== roomIds.length) {
    throw new ApiError(422, "array with valid ids should be sent");
  }
  next();
}

// GET /api/history/:household — both query params are optional, but must be valid when sent.
function validateHistoryQuery(req, res, next) {
  const { taskId, days } = req.query;
  if (taskId && !mongoose.Types.ObjectId.isValid(taskId)) {
    throw new ApiError(422, `taskId must be a valid id`);
  }

  if (days !== undefined && (days < 1 || !Number.isInteger(Number(days)))) {
    throw new ApiError(422, `days must be a whole number >= 1`);
  }
  next();
}

// GET /api/feed/:household — all query params (limit, before, since) are optional, but must be valid when sent.
// limit is capped so one request can't pull the whole feed; before and since must be real dates,
// otherwise new Date(...) is Invalid Date and the Mongo query fails with a 500.
const FEED_MAX_LIMIT = 50;

function validateFeedQuery(req, res, next) {
  const { limit, before, since } = req.query;
  if (limit !== undefined && (!Number.isInteger(Number(limit)) || limit < 1 || limit > FEED_MAX_LIMIT)) {
    throw new ApiError(422, `limit must be a whole number between 1 and ${FEED_MAX_LIMIT}`);
  }

  if (before !== undefined && isNaN(new Date(before).getTime())) {
    throw new ApiError(422, "before must be a valid date");
  }

  if (since !== undefined && isNaN(new Date(since).getTime())) {
    throw new ApiError(422, "since must be a valid date");
  }
  next();
}

// POST /api/ai/command — the text is sent to a paid model, so its length is capped.
const AI_TEXT_MAX_LENGTH = 500;

function validateAiCommand(req, res, next) {
  const { text } = req.body;
  if (typeof text !== "string" || !text.trim() || text.length > AI_TEXT_MAX_LENGTH) {
    throw new ApiError(422, `text is required and must be a non-empty string of up to ${AI_TEXT_MAX_LENGTH} characters`);
  }
  next();
}

module.exports = { validateRoom, validateCreateTask, validateUpdateTask, validateSubscription, validateDeleteSubscription, validateObjectIdParam, validateReorderRooms, validateHistoryQuery, validateFeedQuery, validateAiCommand };