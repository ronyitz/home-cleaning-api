const express = require("express");
const { createTask, getTasks, getTasksPerRoom,completeTask, deleteTask, updateTask } = require("../controllers/taskController");
const { validateCreateTask, validateUpdateTask, validateObjectIdParam } = require("../middleware/validation");
const { requireSameHousehold, requireHouseholdRoomForCreateTask, requireHouseholdRoomGetTasks, requireTaskHousehold} = require("../middleware/authorization");

const router = express.Router();

/**
 * @swagger
 * /tasks:
 *   get:
 *     summary: Get all tasks
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: List of tasks
 *   post:
 *     summary: Create a task
 *     description: >
 *       A recurring task (the default) needs frequency. A one-time task (type "once") needs dueDate
 *       and must not send frequency, status or lastCompletedAt.
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, room]
 *             properties:
 *               name:
 *                 type: string
 *               room:
 *                 type: string
 *                 description: Room id
 *               type:
 *                 type: string
 *                 enum: [recurring, once]
 *                 default: recurring
 *               frequency:
 *                 type: number
 *                 description: Days between cleanings. Required for a recurring task, not allowed for a one-time task
 *               status:
 *                 type: string
 *                 enum: [good, middle, bad]
 *                 description: Recurring task only
 *               lastCompletedAt:
 *                 type: string
 *                 format: date-time
 *                 description: Recurring task only
 *               dueDate:
 *                 type: string
 *                 format: date-time
 *                 description: Required for a one-time task, saved as nextDueAt
 *               note:
 *                 type: string
 *     responses:
 *       201:
 *         description: Task created
 *       404:
 *         description: Room not found
 *       422:
 *         description: Invalid fields, or fields that don't fit the task type
 */
router.get("/:household",requireSameHousehold, getTasks);
router.post("/", validateCreateTask, requireHouseholdRoomForCreateTask, createTask);

/**
 * @swagger
 * /tasks/room/{roomId}:
 *   get:
 *     summary: Get tasks for a specific room
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: roomId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: List of tasks for the room
 */
router.get("/room/:roomId", validateObjectIdParam("roomId"), requireHouseholdRoomGetTasks, getTasksPerRoom);

/**
 * @swagger
 * /tasks/{taskId}/complete:
 *   patch:
 *     summary: Mark a task as completed
 *     description: >
 *       A recurring task gets its next due date recomputed. A one-time task is deleted.
 *       Both are saved in the history and sent to the activity feed.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Task updated
 *       404:
 *         description: Task not found
 */
router.patch("/:taskId/complete", validateObjectIdParam("taskId"), requireTaskHousehold, completeTask);

/**
 * @swagger
 * /tasks/{taskId}:
 *   delete:
 *     summary: Delete a task by id
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Task deleted
 *       404:
 *         description: Task not found
 *   put:
 *     summary: Update a task
 *     description: >
 *       The task type can't be changed. A recurring task needs frequency and can't get dueDate.
 *       A one-time task can change name, note and dueDate only.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name:
 *                 type: string
 *               frequency:
 *                 type: number
 *                 description: Required for a recurring task, not allowed for a one-time task
 *               lastCompletedAt:
 *                 type: string
 *                 format: date-time
 *                 description: Recurring task only
 *               type:
 *                 type: string
 *                 enum: [recurring, once]
 *                 description: Optional. If sent, must match the task's current type
 *               dueDate:
 *                 type: string
 *                 format: date-time
 *                 description: One-time task only. If not sent, the current due date stays
 *               note:
 *                 type: string
 *     responses:
 *       200:
 *         description: Task updated
 *       404:
 *         description: Task not found
 *       422:
 *         description: Invalid fields, a changed type, or fields that don't fit the task type
 */
router.delete("/:taskId", validateObjectIdParam("taskId"), requireTaskHousehold, deleteTask);
router.put("/:taskId", validateObjectIdParam("taskId"), requireTaskHousehold, validateUpdateTask, updateTask);

module.exports = router;
