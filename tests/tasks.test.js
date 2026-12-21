process.env.RATE_LIMIT_ENABLED = "false";
process.env.JWT_SECRET = "test-secret";

// Replace the notification queue, so loading the app doesn't connect to Redis.
jest.mock("../src/queues/notificationQueue", () => ({
  notificationQueue: { add: jest.fn() },
}));

const request = require("supertest");
const app = require("../src/app");
const Room = require("../src/models/Room");
const Task = require("../src/models/Task");
const TaskCompletion = require("../src/models/TaskCompletion");
const User = require("../src/models/User");
const { notificationQueue } = require("../src/queues/notificationQueue");

const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

let mongoServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongoServer.getUri());
}, 60000);

afterEach(async () => {
  jest.restoreAllMocks();
  const collections = mongoose.connection.collections;
  for (const name in collections) {
    await collections[name].deleteMany({});
  }
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

// Signs up a new user who opens a new household, so they are its admin.
// Returns { token, household, inviteCode } from the signup response.
async function signupAdmin(email, groupName) {
  const response = await request(app)
    .post("/api/auth/signup")
    .send({ email, password: "password", firstName: "Test", lastName: "Admin", groupName });
  return response.body;
}

// Creates a room with no tasks in the household of the given admin token.
// Returns the created room from the response.
async function createRoom(token, name = "Kitchen") {
  const response = await request(app)
    .post("/api/rooms")
    .send({ name, type: "kitchen" })
    .set("Authorization", `Bearer ${token}`);
  return response.body;
}

// Creates a task in the given room, due every 7 days and completed just now.
// Returns the created task from the response.
async function createTask(token, roomId, name = "Dishes", lastCompletedAt) {
  const response = await request(app)
    .post("/api/tasks")
    .send({ name, room: roomId, frequency: 7, status: "good", lastCompletedAt: lastCompletedAt ? lastCompletedAt : new Date() })
    .set("Authorization", `Bearer ${token}`);
  return response.body;
}

// Creates a one-time task in the given room, due on 2026-12-25.
// Returns the created task from the response.
async function func_createOnceTask(token, roomId, name = "Hang a shelf") {
  const response = await request(app)
    .post("/api/tasks")
    .send({ name, room: roomId, type: "once", dueDate: "2026-12-25T00:00:00.000Z" })
    .set("Authorization", `Bearer ${token}`);
  return response.body;
}

describe("GET /api/tasks/:household", () => {
  it("should return 403 for another household", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const admin2 = await signupAdmin("admin2@example.com", "MyHousehold2");
    const response = await request(app).get(`/api/tasks/${admin.household}`).set("Authorization", `Bearer ${admin2.token}`);
    expect(response.statusCode).toBe(403);
  });

  it("should return 200 with only the household's tasks", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const admin2 = await signupAdmin("admin2@example.com", "MyHousehold2");
    const room = await createRoom(admin.token);
    const room2 = await createRoom(admin2.token);
    await createTask(admin.token, room._id, "Dishes");
    await createTask(admin2.token, room2._id, "Laundry");
    const response = await request(app).get(`/api/tasks/${admin.household}`).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(200);
    expect(response.body.length).toBe(1);
    expect(response.body[0].name).toBe("Dishes");
    expect(await Task.countDocuments()).toBe(2);
  });

  it("should return only tasks due within maxNextDays", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const lastCompletedAt = new Date();
    // Dishes is due in 2 days, Windows in 30 days.
    await request(app).post("/api/tasks").send({ name: "Dishes", room: room._id, frequency: 2, status: "good", lastCompletedAt }).set("Authorization", `Bearer ${admin.token}`);
    await request(app).post("/api/tasks").send({ name: "Windows", room: room._id, frequency: 30, status: "good", lastCompletedAt }).set("Authorization", `Bearer ${admin.token}`);
    const response = await request(app).get(`/api/tasks/${admin.household}?maxNextDays=7`).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(200);
    expect(response.body.length).toBe(1);
    expect(response.body[0].name).toBe("Dishes");
    expect(await Task.countDocuments()).toBe(2);
    const response2 = await request(app).get(`/api/tasks/${admin.household}?maxNextDays=40`).set("Authorization", `Bearer ${admin.token}`);
    expect(response2.statusCode).toBe(200);
    expect(response2.body.length).toBe(2);
  });
});

describe("GET /api/tasks/room/:roomId", () => {
  it("should return 403 for a room of another household", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const admin2 = await signupAdmin("admin2@example.com", "MyHousehold2");
    const room = await createRoom(admin.token);
    await createTask(admin.token, room._id);
    const response2 = await request(app).get(`/api/tasks/room/${room._id}`).set("Authorization", `Bearer ${admin2.token}`);
    expect(response2.statusCode).toBe(403);
    expect(response2.body.error.message).toBe("Unauthorized");
    expect(await Task.countDocuments()).toBe(1);
  });

  it("should return 200 with the room's tasks sorted by next due date", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const lastCompletedAt = new Date("2026-01-01T00:00:00.000Z");
    // Created in the opposite order of their due dates: Floor is due in 10 days, Dishes in 2.
    await request(app).post("/api/tasks").send({ name: "Floor", room: room._id, frequency: 10, status: "good", lastCompletedAt }).set("Authorization", `Bearer ${admin.token}`);
    await request(app).post("/api/tasks").send({ name: "Dishes", room: room._id, frequency: 2, status: "good", lastCompletedAt }).set("Authorization", `Bearer ${admin.token}`);
    expect(await Task.countDocuments()).toBe(2);
    const response2 = await request(app).get(`/api/tasks/room/${room._id}`).set("Authorization", `Bearer ${admin.token}`);
    expect(response2.statusCode).toBe(200);
    expect(response2.body.length).toBe(2);
    expect(new Date(response2.body[0].nextDueAt).getTime()).toBeLessThan(new Date(response2.body[1].nextDueAt).getTime());
  });
});

describe("POST /api/tasks", () => {
  it("should return 422 when the name is missing or the frequency is invalid", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const response = await request(app).post("/api/tasks").send({ name: null, room: room._id, frequency: 7, status: "good", lastCompletedAt: new Date() }).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(422);
    expect(response.body.error.message).toBe("name is required and must be a non-empty string");
    const response2 = await request(app).post("/api/tasks").send({ name: "ניקיון רצפה", room: room._id, frequency: "hi", status: "good", lastCompletedAt: new Date() }).set("Authorization", `Bearer ${admin.token}`);
    expect(response2.statusCode).toBe(422);
    expect(response2.body.error.message).toBe("frequency is required and must be a number >= 1");
    expect(await Task.countDocuments()).toBe(0);
  });

  it("should return 403 when creating a task in a room of another household", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const admin2 = await signupAdmin("admin2@example.com", "MyHousehold2");
    const room = await createRoom(admin.token);
    const response = await request(app).post("/api/tasks").send({ name: "ניקיון רצפה", room: room._id, frequency: 7, status: "good", lastCompletedAt: new Date() }).set("Authorization", `Bearer ${admin2.token}`);
    expect(response.statusCode).toBe(403);
    expect(response.body.error.message).toBe("Unauthorized");
    expect(await Task.countDocuments()).toBe(0);
  });

  it("should return 201 and create the task with its next due date", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const lastCompletedAt = new Date("2026-01-01T00:00:00.000Z");
    const response = await request(app).post("/api/tasks").send({ name: "ניקיון רצפה", room: room._id, frequency: 7, status: "good", lastCompletedAt: lastCompletedAt }).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(201);
    expect(response.body.nextDueAt).toBe("2026-01-08T00:00:00.000Z");
    expect(await Task.countDocuments()).toBe(1);
  });

  it("should return 409 when the room already has a task with the same name", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    await createTask(admin.token, room._id);
    const response2 = await request(app).post("/api/tasks").send({ name: "Dishes", room: room._id, frequency: 7, status: "good", lastCompletedAt: new Date() }).set("Authorization", `Bearer ${admin.token}`);
    expect(response2.statusCode).toBe(409);
    expect(response2.body.error.message).toBe("duplicated, already exists");
    expect(await Task.countDocuments()).toBe(1);
  });

  // Without lastCompletedAt the service starts from now, so nextDueAt is now + frequency days (status "good").
  it("should return 201 and start from now when lastCompletedAt is not sent", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const before = Date.now();
    // Sent directly, not with the createTask helper, because the helper always sends lastCompletedAt.
    const response = await request(app).post("/api/tasks").send({ name: "Dishes", room: room._id, frequency: 7, status: "good" }).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(201);

    const DAY_IN_MS = 24 * 60 * 60 * 1000;
    const completedAt = new Date(response.body.lastCompletedAt).getTime();
    const nextDueAt = new Date(response.body.nextDueAt).getTime();
    expect(completedAt).toBeGreaterThanOrEqual(before);
    // Both dates come from the same "now", so the gap is exactly 7 days.
    expect(nextDueAt - completedAt).toBe(7 * DAY_IN_MS);
  });

  // "abc" is not a date; null and a number are not date strings. None of them may create a task.
  it("should return 422 when lastCompletedAt is not a valid date string", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);

    for (const lastCompletedAt of ["abc", null, 5]) {
      const response = await request(app).post("/api/tasks").send({ name: "Dishes", room: room._id, frequency: 7, status: "good", lastCompletedAt }).set("Authorization", `Bearer ${admin.token}`);
      expect(response.statusCode).toBe(422);
      expect(response.body.error.message).toBe("lastCompletedAt must be a valid date");
    }
    expect(await Task.countDocuments()).toBe(0);
  });
});

describe("POST /api/tasks (one-time task)", () => {
  it("should return 201 and create a one-time task due on dueDate, with no frequency and not completed", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const response = await request(app).post("/api/tasks").send({ name: "Hang a shelf", room: room._id, type: "once", dueDate: "2026-12-25T00:00:00.000Z" }).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(201);
    expect(response.body.type).toBe("once");
    expect(response.body.nextDueAt).toBe("2026-12-25T00:00:00.000Z");
    expect(response.body.frequency).toBeUndefined();
    expect(response.body.lastCompletedAt).toBeUndefined();
    expect(await Task.countDocuments()).toBe(1);
  });

  // Missing, not a date, and not a string: none of them may create a task.
  it("should return 422 when dueDate is missing or not a valid date string", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);

    for (const dueDate of [undefined, "abc", null, 5]) {
      const response = await request(app).post("/api/tasks").send({ name: "Hang a shelf", room: room._id, type: "once", dueDate }).set("Authorization", `Bearer ${admin.token}`);
      expect(response.statusCode).toBe(422);
      expect(response.body.error.message).toBe("dueDate is required for a one-time task and must be a valid date");
    }
    expect(await Task.countDocuments()).toBe(0);
  });

  // These fields only compute a recurring task's next due date, so a one-time task rejects each of them.
  it("should return 422 when frequency, status or lastCompletedAt is sent", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);

    for (const extra of [{ frequency: 7 }, { status: "good" }, { lastCompletedAt: "2026-12-01T00:00:00.000Z" }]) {
      const response = await request(app).post("/api/tasks").send({ name: "Hang a shelf", room: room._id, type: "once", dueDate: "2026-12-25T00:00:00.000Z", ...extra }).set("Authorization", `Bearer ${admin.token}`);
      expect(response.statusCode).toBe(422);
      expect(response.body.error.message).toBe("frequency, status and lastCompletedAt are not allowed for a one-time task");
    }
    expect(await Task.countDocuments()).toBe(0);
  });

  it("should return 422 when type is not recurring or once", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const response = await request(app).post("/api/tasks").send({ name: "Dishes", room: room._id, type: "weekly", frequency: 7, status: "good" }).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(422);
    expect(response.body.error.message).toBe("type must be one of: recurring, once");
    expect(await Task.countDocuments()).toBe(0);
  });
});

describe("PUT /api/tasks/:taskId", () => {
  it("should return 422 when the name is missing or the frequency is invalid", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const task = await createTask(admin.token, room._id);

    const response = await request(app).put(`/api/tasks/${task._id}`).send({ name: null, frequency: 7 }).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(422);
    expect(response.body.error.message).toBe("name is required and must be a non-empty string");

    const response2 = await request(app).put(`/api/tasks/${task._id}`).send({ name: "Floor", frequency: 0 }).set("Authorization", `Bearer ${admin.token}`);
    expect(response2.statusCode).toBe(422);
    expect(response2.body.error.message).toBe("frequency is required and must be a number >= 1");

    const unchanged = await Task.findById(task._id);
    expect(unchanged.name).toBe("Dishes");
    expect(unchanged.frequency).toBe(7);
  });

  it("should return 403 for a task of another household", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const admin2 = await signupAdmin("admin2@example.com", "MyHousehold2");
    const room = await createRoom(admin.token);
    const task = await createTask(admin.token, room._id);

    const response = await request(app).put(`/api/tasks/${task._id}`).send({ name: "Floor", frequency: 3 }).set("Authorization", `Bearer ${admin2.token}`);
    expect(response.statusCode).toBe(403);

    const unchanged = await Task.findById(task._id);
    expect(unchanged.name).toBe("Dishes");
  });

  it("should return 200 and update the task and its next due date", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const created = await request(app).post("/api/tasks").send({ name: "Dishes", room: room._id, frequency: 7, status: "good", lastCompletedAt: new Date("2026-01-01T00:00:00.000Z") }).set("Authorization", `Bearer ${admin.token}`);

    // Only name and frequency are sent, so lastCompletedAt must be kept and nextDueAt recalculated from it.
    const response = await request(app).put(`/api/tasks/${created.body._id}`).send({ name: "Floor", frequency: 10 }).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(200);
    expect(response.body.name).toBe("Floor");
    expect(response.body.frequency).toBe(10);
    expect(response.body.lastCompletedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(response.body.nextDueAt).toBe("2026-01-11T00:00:00.000Z");

    const updated = await Task.findById(created.body._id);
    expect(updated.name).toBe("Floor");
  });

  // null would otherwise be saved and wipe the existing date.
  it("should return 422 and keep the task unchanged when lastCompletedAt is not a valid date string", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    // An old date, so a value that was wrongly saved would be visible.
    const created = await request(app).post("/api/tasks").send({ name: "Dishes", room: room._id, frequency: 7, status: "good", lastCompletedAt: "2026-01-01T00:00:00.000Z" }).set("Authorization", `Bearer ${admin.token}`);

    for (const lastCompletedAt of ["abc", null, 5]) {
      const response = await request(app).put(`/api/tasks/${created.body._id}`).send({ name: "Dishes", frequency: 7, lastCompletedAt }).set("Authorization", `Bearer ${admin.token}`);
      expect(response.statusCode).toBe(422);
      expect(response.body.error.message).toBe("lastCompletedAt must be a valid date");
    }

    const unchanged = await Task.findById(created.body._id);
    expect(unchanged.lastCompletedAt.toISOString()).toBe("2026-01-01T00:00:00.000Z");
  });
});

describe("PUT /api/tasks/:taskId (task types)", () => {
  it("should return 200 and move a one-time task's due date", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const task = await func_createOnceTask(admin.token, room._id);

    const response = await request(app).put(`/api/tasks/${task._id}`).send({ name: "Hang two shelves", dueDate: "2026-12-30T00:00:00.000Z" }).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(200);
    expect(response.body.name).toBe("Hang two shelves");
    expect(response.body.nextDueAt).toBe("2026-12-30T00:00:00.000Z");
    expect(response.body.type).toBe("once");
  });

  it("should return 200 and keep the due date when a one-time task is updated without dueDate", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const task = await func_createOnceTask(admin.token, room._id);

    const response = await request(app).put(`/api/tasks/${task._id}`).send({ name: "Hang two shelves" }).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(200);
    expect(response.body.nextDueAt).toBe("2026-12-25T00:00:00.000Z");
  });

  it("should return 422 when frequency, status or lastCompletedAt is sent for a one-time task", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const task = await func_createOnceTask(admin.token, room._id);

    for (const extra of [{ frequency: 7 }, { status: "good" }, { lastCompletedAt: "2026-12-01T00:00:00.000Z" }]) {
      const response = await request(app).put(`/api/tasks/${task._id}`).send({ name: "Hang a shelf", ...extra }).set("Authorization", `Bearer ${admin.token}`);
      expect(response.statusCode).toBe(422);
      expect(response.body.error.message).toBe("frequency, status and lastCompletedAt are not allowed for a one-time task");
    }
    const unchanged = await Task.findById(task._id);
    expect(unchanged.frequency).toBeUndefined();
  });

  it("should return 422 and keep the task unchanged when the type is changed", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const onceTask = await func_createOnceTask(admin.token, room._id);
    const recurringTask = await createTask(admin.token, room._id);

    const response = await request(app).put(`/api/tasks/${onceTask._id}`).send({ name: "Hang a shelf", type: "recurring", frequency: 7 }).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(422);
    expect(response.body.error.message).toBe("task type cannot be changed");

    const response2 = await request(app).put(`/api/tasks/${recurringTask._id}`).send({ name: "Dishes", type: "once", dueDate: "2026-12-25T00:00:00.000Z" }).set("Authorization", `Bearer ${admin.token}`);
    expect(response2.statusCode).toBe(422);
    expect(response2.body.error.message).toBe("task type cannot be changed");

    expect((await Task.findById(onceTask._id)).type).toBe("once");
    expect((await Task.findById(recurringTask._id)).type).toBe("recurring");
  });

  it("should return 422 when a recurring task gets a dueDate or no frequency", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const task = await createTask(admin.token, room._id);

    const response = await request(app).put(`/api/tasks/${task._id}`).send({ name: "Dishes", frequency: 7, dueDate: "2026-12-25T00:00:00.000Z" }).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(422);
    expect(response.body.error.message).toBe("dueDate is only allowed for a one-time task");

    const response2 = await request(app).put(`/api/tasks/${task._id}`).send({ name: "Dishes" }).set("Authorization", `Bearer ${admin.token}`);
    expect(response2.statusCode).toBe(422);
    expect(response2.body.error.message).toBe("frequency is required and must be a number >= 1");
  });

  it("should return 422 when dueDate is not a valid date", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const task = await func_createOnceTask(admin.token, room._id);

    const response = await request(app).put(`/api/tasks/${task._id}`).send({ name: "Hang a shelf", dueDate: "abc" }).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(422);
    expect(response.body.error.message).toBe("dueDate must be a valid date");
  });

  // An unknown type is stopped by the validation, before updateTask loads the task.
  it("should return 422 and keep the task unchanged when type is not recurring or once", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const task = await createTask(admin.token, room._id);

    const response = await request(app).put(`/api/tasks/${task._id}`).send({ name: "Floor", type: "unknownType", frequency: 3 }).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(422);
    expect(response.body.error.message).toBe("type must be one of: recurring, once");

    const unchanged = await Task.findById(task._id);
    expect(unchanged.name).toBe("Dishes");
    expect(unchanged.type).toBe("recurring");
  });
});

describe("PATCH /api/tasks/:taskId/complete", () => {
  // notificationQueue.add is a jest.fn from the module mock - restoreAllMocks doesn't reset it,
  // so clear its recorded calls before each test.
  beforeEach(() => {
    notificationQueue.add.mockClear();
  });

  it("should return 404 when the task does not exist", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const missingId = new mongoose.Types.ObjectId();
    const response = await request(app).patch(`/api/tasks/${missingId}/complete`).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(404);
  });

  it("should return 403 for a task of another household", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const admin2 = await signupAdmin("admin2@example.com", "MyHousehold2");
    const room = await createRoom(admin.token);
    const task = await createTask(admin.token, room._id);
    const response = await request(app).patch(`/api/tasks/${task._id}/complete`).set("Authorization", `Bearer ${admin2.token}`);
    expect(response.statusCode).toBe(403);

  });

  it("should return 200 and update lastCompletedAt and nextDueAt", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    // Last completed long ago, so the change made by completing the task is visible.
    const task = await request(app).post("/api/tasks").send({ name: "Dishes", room: room._id, frequency: 7, status: "good", lastCompletedAt: new Date("2026-01-01T00:00:00.000Z") }).set("Authorization", `Bearer ${admin.token}`);
    expect(task.body.nextDueAt).toBe("2026-01-08T00:00:00.000Z");

    const before = Date.now();
    const response = await request(app).patch(`/api/tasks/${task.body._id}/complete`).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(200);

    const DAY_IN_MS = 24 * 60 * 60 * 1000;
    const completedAt = new Date(response.body.lastCompletedAt).getTime();
    const nextDueAt = new Date(response.body.nextDueAt).getTime();
    expect(completedAt).toBeGreaterThanOrEqual(before);
    expect(nextDueAt - completedAt).toBeGreaterThanOrEqual(7 * DAY_IN_MS);
    expect(nextDueAt - completedAt).toBeLessThan(7 * DAY_IN_MS + 1000);
  });

  // Completing a task saves one TaskCompletion with the task's household, task and room names, and the user who did it.
  it("should create a TaskCompletion with the task details and the completing user", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const task = await createTask(admin.token, room._id);
    const response = await request(app).patch(`/api/tasks/${task._id}/complete`).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(200);

    const user = await User.findOne({ email: "admin@example.com" });
    const completions = await TaskCompletion.find({ task: task._id });
    expect(completions).toHaveLength(1);
    expect(completions[0].taskName).toBe("Dishes");
    expect(completions[0].roomName).toBe("Kitchen");
    expect(completions[0].household.toString()).toBe(admin.household);
    expect(completions[0].completedBy.toString()).toBe(user._id.toString());
  });

  // The worker picks this job up and sends a push to the household's subscriptions.
  it("should add one task-completed job with the household, task and user name", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const task = await createTask(admin.token, room._id);
    const response = await request(app).patch(`/api/tasks/${task._id}/complete`).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(200);

    expect(notificationQueue.add).toHaveBeenCalledTimes(1);
    expect(notificationQueue.add).toHaveBeenCalledWith("task-completed", {
      householdId: admin.household,
      title: "Kitchen - Dishes",
      body: "המשימה בוצעה על ידי Test",
    });
  });

  // TaskCompletion.create fails inside the transaction, so the task update is rolled back too.
  it("should return 500 and leave the task unchanged when saving the completion fails", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    // Last completed long ago, so a task update that was not rolled back would be visible.
    const oldDate = new Date("2026-01-01T00:00:00.000Z");
    const task = await request(app).post("/api/tasks").send({ name: "Dishes", room: room._id, frequency: 7, status: "good", lastCompletedAt: oldDate }).set("Authorization", `Bearer ${admin.token}`);

    jest.spyOn(TaskCompletion, "create").mockRejectedValueOnce(new Error("database failure"));
    const response = await request(app).patch(`/api/tasks/${task.body._id}/complete`).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(500);

    const taskInDb = await Task.findById(task.body._id);
    expect(taskInDb.lastCompletedAt.toISOString()).toBe(oldDate.toISOString());
    expect(await TaskCompletion.countDocuments()).toBe(0);
    // Nothing was completed, so nobody should be notified.
    expect(notificationQueue.add).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/tasks/:taskId/complete (one-time task)", () => {
  beforeEach(() => {
    notificationQueue.add.mockClear();
  });

  it("should return 200, delete the task and keep one history row with its names", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const task = await func_createOnceTask(admin.token, room._id);

    const response = await request(app).patch(`/api/tasks/${task._id}/complete`).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(200);
    expect(await Task.findById(task._id)).toBeNull();

    const completions = await TaskCompletion.find({ task: task._id });
    expect(completions).toHaveLength(1);
    expect(completions[0].taskName).toBe("Hang a shelf");
    expect(completions[0].roomName).toBe("Kitchen");
    // The household is still told, like for any completed task.
    expect(notificationQueue.add).toHaveBeenCalledTimes(1);
  });

  // Double click, or two members completing it together: the second request finds no task.
  it("should return 404 when the one-time task is completed a second time", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const task = await func_createOnceTask(admin.token, room._id);

    await request(app).patch(`/api/tasks/${task._id}/complete`).set("Authorization", `Bearer ${admin.token}`);
    const response = await request(app).patch(`/api/tasks/${task._id}/complete`).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(404);
    expect(await TaskCompletion.countDocuments()).toBe(1);
  });

  // The unique index is on room + name, so a kept task would block creating it again.
  it("should allow creating a task with the same name in the same room after completion", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const task = await func_createOnceTask(admin.token, room._id);
    await request(app).patch(`/api/tasks/${task._id}/complete`).set("Authorization", `Bearer ${admin.token}`);

    const again = await request(app).post("/api/tasks").send({ name: "Hang a shelf", room: room._id, type: "once", dueDate: "2026-12-30T00:00:00.000Z" }).set("Authorization", `Bearer ${admin.token}`);
    expect(again.statusCode).toBe(201);
  });

  // TaskCompletion.create fails inside the transaction, so the delete is rolled back too.
  it("should return 500 and keep the task when saving the completion fails", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const task = await func_createOnceTask(admin.token, room._id);

    jest.spyOn(TaskCompletion, "create").mockRejectedValueOnce(new Error("database failure"));
    const response = await request(app).patch(`/api/tasks/${task._id}/complete`).set("Authorization", `Bearer ${admin.token}`);
    expect(response.statusCode).toBe(500);
    expect(await Task.findById(task._id)).not.toBeNull();
    expect(notificationQueue.add).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/tasks/:taskId", () => {
  it("should return 403 for a task of another household", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const admin2 = await signupAdmin("admin2@example.com", "MyHousehold2");
    const room = await createRoom(admin.token);
    const task = await createTask(admin.token, room._id);
    const res = await request(app).delete(`/api/tasks/${task._id}`).set("Authorization", `Bearer ${admin2.token}`);
    expect(res.statusCode).toBe(403);
    expect(await Task.findById(task._id)).not.toBeNull();
  });

  it("should return 200 and delete the task", async () => {
    const admin = await signupAdmin("admin@example.com", "MyHousehold");
    const room = await createRoom(admin.token);
    const task = await createTask(admin.token, room._id);
    const res = await request(app).delete(`/api/tasks/${task._id}`).set("Authorization", `Bearer ${admin.token}`);
    expect(res.statusCode).toBe(200);
    const taskExists = await Task.findById(task._id);
    expect(taskExists).toBeNull();
    const roomExists = await Room.findById(room._id);
    expect(roomExists).not.toBeNull();
  });
});
