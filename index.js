const express = require('express');
const app = express()
const cors = require('cors')
require('dotenv').config()
const { MongoClient, ServerApiVersion} = require('mongodb');
const { jwtVerify, createRemoteJWKSet } = require('jose-cjs');
const PORT = process.env.PORT
const { rateLimitMiddleware, createLimiter } = require("./rateLimit");
app.use(cors());
app.use(express.json());
app.use(
  "/api",
  rateLimitMiddleware({
    name: "api",
    limit: 100,
    windowSeconds: 60,
    message: "অনেক বেশি রিকোয়েস্ট হয়েছে, কিছুক্ষণ পরে আবার করুন।",
  })
);
const crypto = require("crypto");
const { getAuth, hashOtp } = require("./lib/auth"); 


const { ObjectId } = require('mongodb');
const uri = process.env.MONGODB_SERVER_URL;




// ===== limiter ও helper =====
const otpRequestLimiter = rateLimitMiddleware({
  name: "otp-request",
  limit: 5,
  windowSeconds: 15 * 60,
  message: "অনেকবার চেষ্টা হয়েছে, ১৫ মিনিট পরে আবার করুন।",
});

const otpVerifyLimiter = rateLimitMiddleware({
  name: "otp-verify",
  limit: 10,
  windowSeconds: 15 * 60,
  message: "অনেকবার ভুল চেষ্টা হয়েছে, ১৫ মিনিট পরে আবার করুন।",
});

// একই ইমেইলে অনেক IP থেকে হামলা ঠেকাতে ইমেইল ধরেও সীমা
const otpRequestEmailLimiter = createLimiter({
  name: "otp-request-email",
  limit: 3,
  windowSeconds: 15 * 60,
});
const otpVerifyEmailLimiter = createLimiter({
  name: "otp-verify-email",
  limit: 10,
  windowSeconds: 15 * 60,
});

// শুধু সাধারণ লেখা (string) গ্রহণ করা হবে, object বা array নয়
const isText = (value, max) =>
  typeof value === "string" && value.length > 0 && value.length <= max;

const normalizeEmail = (value) => value.trim().toLowerCase();

// findOneAndUpdate-এর ফলাফল mongodb ড্রাইভারের সংস্করণ অনুযায়ী আলাদা হয়
const unwrap = (result) =>
  result && typeof result === "object" && "lastErrorObject" in result
    ? result.value
    : result;

const MAX_OTP_ATTEMPTS = 5;




app.get('/favicon.ico', (req, res) => res.status(204).end());
app.get('/favicon.png', (req, res) => res.status(204).end());

app.get('/', (req, res) => {
  res.send('EduManage Express Server Running!')
})

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  }
});


const JWKS = createRemoteJWKSet(
  new URL(`${process.env.BETTER_AUTH_URL}/api/auth/jwks`)
);



const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"];

const verifyToken = async (req, res, next) => {
  const authHeader = req?.headers?.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).send({ message: "Unauthorized access: Missing token header" });
  }

  const token = authHeader.split(" ")[1];
  if (!token) {
    return res.status(401).send({ message: "Unauthorized access: Token not found" });
  }

  try {
    const { payload } = await jwtVerify(token, JWKS);
    req.user = payload;

    // Demo ইউজার শুধু দেখতে পারবে, কিছু বদলাতে পারবে না
    if (payload.isDemo === true && !SAFE_METHODS.includes(req.method)) {
      return res.status(403).send({
        success: false,
        isDemo: true,
        message: "Not Allowed! You are in Read-Only Demo Mode.",
      });
    }

    next();
  } catch (error) {
    console.error("Token Verification Error:", error.message);
    return res.status(403).send({ message: "Forbidden access: Invalid or expired token" });
  }
};


async function run() {
  try {
    // Connect the client to the server	(optional starting in v4.7)
    // await client.connect();
    
    const db = client.db("edumanage"); 
    const usersCollection = db.collection("user"); 
    const attendanceCollection = db.collection("attendance");
    const teacherAttendanceCollection = db.collection("teacherAttendance");
    const feesCollection = db.collection("fees");
    const settingsCollection = db.collection("settings");
    const noticeCollection = db.collection("notices");
    const routineCollection = db.collection("routine");
    const marksCollection = db.collection("marks");
    const assignmentsCollection = db.collection("assignments");
    const submissionsCollection = db.collection("submissions");
    const paymentsCollection = db.collection("payments");
    const admissionCollection = db.collection("admission");
    const notificationsCollection = db.collection("notifications");
    const libraryCategoryCollection = db.collection("libraryCategoryCollection");
    const libraryCollection = db.collection("libraryCollection");
    const calendarCollection = db.collection("calendarCollection");

async function generateApplicationId() {
  const currentYear = new Date().getFullYear();
  const count = await admissionCollection.countDocuments();
  const sequenceNumber = String(count + 1).padStart(5, '0');
  return `ADM-${currentYear}-${sequenceNumber}`;
}

// Helper Function: 
async function createNotification({ recipientRole, recipientEmail, targetClass, targetGroup, title, message, type, link }) {
  try {
    await notificationsCollection.insertOne({
      recipientRole,   // 'student', 'teacher', 'admin', 'all'
      recipientEmail: recipientEmail || null, 
      targetClass: targetClass || null,  
      targetGroup: targetGroup || null,    
      title,
      message,
      type,            
      link,       
      isRead: false,
      createdAt: new Date()
    });
  } catch (err) {
    console.error("Notification creation error:", err);
  }
}

async function setupLibraryIndexes() {
  try {
    await libraryCategoryCollection.createIndex({ name: 1 }, { unique: true });
    await libraryCategoryCollection.createIndex({ slug: 1 }, { unique: true });

    await libraryCollection.createIndex({ categoryId: 1 });
    await libraryCollection.createIndex({ className: 1 });
    
    
    // await libraryCollection.createIndex({ title: "text", author: "text" });

    console.log("Digital Library collections and indexes initialized successfully.");
  } catch (error) {
    console.error("Error setting up library indexes:", error);
  }
}


setupLibraryIndexes();


const CALENDAR_TYPES = ["Exam", "Holiday", "Event", "Academic"];

// "2027-02-21" ফরম্যাট এবং আসল তারিখ কিনা যাচাই
const isValidDate = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

// শুধু অনুমোদিত ফিল্ডগুলোই ডাটাবেজে যাবে
const validateCalendarEvent = (body = {}) => {
  const text = (value) => (typeof value === "string" ? value.trim() : "");

  const data = {
    title: text(body.title),
    description: text(body.description),
    type: text(body.type),
    startDate: text(body.startDate),
    endDate: text(body.endDate) || text(body.startDate), // একদিনের ইভেন্ট
    academicYear: text(body.academicYear),
  };

  if (!data.title) return { error: "Title is required." };
  if (!CALENDAR_TYPES.includes(data.type)) return { error: "Invalid event type." };
  if (!isValidDate(data.startDate) || !isValidDate(data.endDate)) {
    return { error: "Valid start and end dates are required." };
  }
  if (data.endDate < data.startDate) {
    return { error: "End date cannot be before start date." };
  }
  if (!/^\d{4}$/.test(data.academicYear)) {
    return { error: "Valid academic year is required." };
  }

  return { data };
};



    //  TASK 1.1: ADMIN STATS API
app.get('/api/admin/stats',verifyToken, async (req, res) => {
      try {
        const totalStudents = await usersCollection.countDocuments({ role: "student" });
        const totalTeachers = await usersCollection.countDocuments({ role: "teacher" });
        
        const totalFeesResult = await paymentsCollection.aggregate([
          { $match: { status: "Paid" } },
          { $group: { _id: null, total: { $sum: "$amount" } } }
        ]).toArray();
        const totalFees = totalFeesResult.length > 0 ? totalFeesResult[0].total : 0;

        const totalAttendanceRecords = await attendanceCollection.countDocuments({});
        const presentRecords = await attendanceCollection.countDocuments({ 
          status: { $regex: /^present$/i } 
        });

        const attendancePercentage = totalAttendanceRecords > 0 
          ? `${Math.round((presentRecords / totalAttendanceRecords) * 100)}%` 
          : "0%";

        res.status(200).json({
          success: true,
          stats: {
            totalStudents,
            totalTeachers,
            totalFees,
            attendancePercentage
          }
        });
      } catch (error) {
        console.error("Stats Error:", error);
        res.status(500).json({ success: false, message: "Server error" });
      }
    });

 // ==========================================
// 🚀 TASK 1.2: GET ALL STUDENTS

app.get('/api/admin/students',verifyToken, async (req, res) => {
  try {
    const { classId } = req.query; 
    const query = { role: "student" };

    if (classId) {
      query.$or = [
        { classId: classId },
        { class: classId }
      ];
    }

    const students = await usersCollection
      .find(query)
      .project({ password: 0 }) 
      .sort({ roll: 1, createdAt: -1 }) 
      .toArray();

    res.status(200).json({
      success: true,
      students
    });
  } catch (error) {
    console.error("Fetch Students Error:", error);
    res.status(500).json({ success: false, message: "Failed to fetch students" });
  }
});


// 🚀 TASK 1.2: ADD NEW STUDENT (POST)
app.post('/api/admin/students', verifyToken, async (req, res) => {
  try {
    const {
      name,
      email,
      password,
      studentId,
      class: className,
      group,
    } = req.body;

    // Validation
    if (!name || !email || !password || !studentId || !className) {
      return res.status(400).json({
        success: false,
        message:
          "All required fields (name, email, password, studentId, class) must be provided.",
      });
    }

    // Check existing student information
    const existingStudent = await usersCollection.findOne({
      $or: [{ email }, { studentId }],
    });

    if (existingStudent) {
      return res.status(400).json({
        success: false,
        message: "Student with this Email or Student ID already exists.",
      });
    }

    // Create Better Auth account
    const result = await auth.api.signUpEmail({
      body: {
        name,
        email,
        password,
      },
    });

    if (!result?.user) {
      return res.status(500).json({
        success: false,
        message: "Failed to create student account.",
      });
    }

    // Update Better Auth user with student information
    await usersCollection.updateOne(
      { _id: new ObjectId(result.user.id) },
      {
        $set: {
          role: "student",
          studentId,
          class: className,
          group: group || "General",
          emailVerified: false,
          updatedAt: new Date(),
        },
      }
    );

    return res.status(201).json({
      success: true,
      message: "Student account created successfully!",
      student: {
        id: result.user.id,
        name,
        email,
        role: "student",
        studentId,
        class: className,
        group: group || "General",
      },
    });
  } catch (error) {
    console.error("Add Student Error:", error);

    return res.status(500).json({
      success: false,
      message: error.message || "Internal server error",
    });
  }
});


// ==========================================
// 🚀 TASK 1.2: UPDATE STUDENT (PUT)
// ==========================================
app.put('/api/admin/students/:id',verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { name, email, studentId, class: className, group } = req.body;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid Student ID format" });
    }

    const updatedData = {
      name,
      email,
      studentId,
      class: className,
      group: group || "General",
      updatedAt: new Date()
    };

    const result = await usersCollection.updateOne(
      { _id: new ObjectId(id), role: "student" },
      { $set: updatedData }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({ success: false, message: "Student not found" });
    }

    res.status(200).json({
      success: true,
      message: "Student details updated successfully!"
    });
  } catch (error) {
    console.error("Update Student Error:", error);
    res.status(500).json({ success: false, message: "Failed to update student" });
  }
});

// ==========================================
// 🚀 TASK 1.2: DELETE STUDENT (DELETE)
// ==========================================
app.delete('/api/admin/students/:id',verifyToken, async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid Student ID format" });
    }

    const result = await usersCollection.deleteOne({ _id: new ObjectId(id), role: "student" });

    if (result.deletedCount === 0) {
      return res.status(404).json({ success: false, message: "Student not found" });
    }

    res.status(200).json({
      success: true,
      message: "Student deleted successfully!"
    });
  } catch (error) {
    console.error("Delete Student Error:", error);
    res.status(500).json({ success: false, message: "Failed to delete student" });
  }
});

//  TASK 1.3: GET ALL TEACHERS

app.get('/api/admin/teachers',verifyToken, async (req, res) => {
  try {
    const teachers = await usersCollection
      .find({ role: "teacher" })
      .project({ password: 0 })
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({ success: true, teachers });
  } catch (error) {
    console.error("Fetch Teachers Error:", error);
    res.status(500).json({ success: false, message: "Failed to fetch teachers" });
  }
});


//  TASK 1.3: ADD NEW TEACHER (POST)
// 1. POST: Create New Teacher
app.post('/api/admin/teachers', verifyToken, async (req, res) => {
  try {
    const {
      name,
      email,
      password,
      designation,
      subject,
      qualification, 
      phone          
    } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: "Name, email, and password are required"
      });
    }

    // Check existing user
    const existingUser = await usersCollection.findOne({ email });

    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: "Email already registered"
      });
    }

    // Create Better Auth user
    const authResult = await auth.api.signUpEmail({
      body: {
        name,
        email,
        password
      }
    });

    if (!authResult?.user) {
      return res.status(400).json({
        success: false,
        message: "Failed to create teacher account"
      });
    }

    // Add teacher-specific information
    await usersCollection.updateOne(
      { _id: new ObjectId(authResult.user.id) },
      {
        $set: {
          role: "teacher",
          designation: designation || "Assistant Teacher",
          subject: subject || "General",
          qualification: qualification || "B.Sc / M.Sc in Education", // <--- Save Qualification
          phone: phone || "",                                         // <--- Save Phone
          emailVerified: false,
          updatedAt: new Date()
        }
      }
    );

    res.status(201).json({
      success: true,
      message: "Teacher created successfully",
      teacherId: authResult.user.id
    });

  } catch (error) {
    console.error("Error creating teacher:", error);

    res.status(500).json({
      success: false,
      message: "Failed to create teacher"
    });
  }
});

// 2. PUT: Update Teacher Details
app.put('/api/admin/teachers/:id', verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { 
      name, 
      email, 
      designation, 
      subject, 
      qualification, // <--- New Field
      phone          // <--- New Field
    } = req.body;

    const filter = { _id: new ObjectId(id) };
    const updateDoc = {
      $set: {
        name,
        email,
        designation: designation || "Assistant Teacher",
        subject: subject || "Mathematics",
        qualification: qualification || "", // <--- Update Qualification
        phone: phone || "",                   // <--- Update Phone
        updatedAt: new Date()
      }
    };

    const result = await usersCollection.updateOne(filter, updateDoc);

    if (result.matchedCount === 0) {
      return res.status(404).json({ success: false, message: "Teacher not found" });
    }

    res.status(200).json({ success: true, message: "Teacher updated successfully" });
  } catch (error) {
    console.error("Error updating teacher:", error);
    res.status(500).json({ success: false, message: "Failed to update teacher" });
  }
});
// ==========================================
// 🚀 TASK 1.3: DELETE TEACHER (DELETE)
// ==========================================
app.delete('/api/admin/teachers/:id',verifyToken, async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid Teacher ID" });
    }

    const result = await usersCollection.deleteOne({ _id: new ObjectId(id), role: "teacher" });

    if (result.deletedCount === 0) {
      return res.status(404).json({ success: false, message: "Teacher not found" });
    }

    res.status(200).json({ success: true, message: "Teacher deleted successfully!" });
  } catch (error) {
    console.error("Delete Teacher Error:", error);
    res.status(500).json({ success: false, message: "Failed to delete teacher" });
  }
});

// ==========================================
// 🚀 TASK 1.4: GET ALL USERS FOR ROLE & STATUS MANAGEMENT
// ==========================================
app.get('/api/admin/users',verifyToken, async (req, res) => {
  try {
    const users = await usersCollection
      .find({})
      .project({ password: 0 })
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({ success: true, users });
  } catch (error) {
    res.status(500).json({ success: false, message: "Failed to fetch users" });
  }
});

// ==========================================
// 🚀 TASK 1.4: UPDATE USER ROLE & STATUS (PATCH)
// ==========================================
app.patch('/api/admin/users/:id/access',verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { role, status } = req.body;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid User ID" });
    }

    const updateDoc = {};
    if (role) updateDoc.role = role;
    if (status) updateDoc.status = status; // 'active' or 'blocked'
    updateDoc.updatedAt = new Date();

    const result = await usersCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: updateDoc }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    res.status(200).json({ 
      success: true, 
      message: "User role and status updated successfully!" 
    });
  } catch (error) {
    res.status(500).json({ success: false, message: "Failed to update user access" });
  }
});


// 1. STUDENT ATTENDANCE REPORT API (GET)
app.get('/api/admin/attendance/students',verifyToken,  async (req, res) => {
  try {
    const { date, subject } = req.query;

    let query = {};
    if (date) {
      query.date = date; 
    }
    if (subject && subject !== "All") {
      query.subjectName = subject; 
    }

    const records = await attendanceCollection
      .find(query)
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({ success: true, records });
  } catch (error) {
    console.error("Student attendance fetch error:", error);
    res.status(500).json({ success: false, message: "Failed to fetch student attendance records" });
  }
});




// ==========================================
// 2. TEACHER ATTENDANCE REPORT API (GET)
// ==========================================

app.get('/api/admin/attendance/teachers',verifyToken, async (req, res) => {
  try {
    const { date, subject } = req.query;

    let query = {};
    if (date) {
      query.date = date; // Format: YYYY-MM-DD
    }
    if (subject && subject !== "All") {
      query.subject = subject;
    }

    const records = await teacherAttendanceCollection
      .find(query)
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({ success: true, records });
  } catch (error) {
    console.error("Teacher attendance fetch error:", error);
    res.status(500).json({ success: false, message: "Failed to fetch teacher attendance records" });
  }
});


// 1. POST: Create New Routine Entry

// POST: Create Routine with Overlap Check (Task 2.4)

app.post('/api/admin/routine',verifyToken, async (req, res) => {
  try {
    const { teacherId, teacherName, day, subjectName, classId, group, startTime, endTime, roomNo } = req.body;

    if (!day || !subjectName || !classId || !startTime || !endTime) {
      return res.status(400).json({ success: false, message: "Required routine fields missing" });
    }

    if (roomNo && roomNo !== "N/A") {
      const roomConflict = await routineCollection.findOne({
        day: day,
        roomNo: roomNo,
        $or: [
          { startTime: { $lt: endTime }, endTime: { $gt: startTime } }
        ]
      });

      if (roomConflict) {
        return res.status(400).json({
          success: false,
          message: `Room ${roomNo} is already booked for ${roomConflict.subjectName} on ${day} (${roomConflict.startTime} - ${roomConflict.endTime})`
        });
      }
    }
    if (teacherId) {
      const teacherConflict = await routineCollection.findOne({
        day: day,
        teacherId: teacherId,
        $or: [
          { startTime: { $lt: endTime }, endTime: { $gt: startTime } }
        ]
      });

      if (teacherConflict) {
        return res.status(400).json({
          success: false,
          message: `Teacher (${teacherName || teacherId}) already has a class in Room ${teacherConflict.roomNo} at this time (${teacherConflict.startTime} - ${teacherConflict.endTime})!`
        });
      }
    }
    const newRoutine = {
      teacherId: teacherId || "",
      teacherName: teacherName || "Unassigned",
      day,
      subjectName,
      classId,
      group: group || "General",
      startTime,
      endTime,
      roomNo: roomNo || "N/A",
      createdAt: new Date(),
      updatedAt: new Date()
    };

    const result = await routineCollection.insertOne(newRoutine);
     if (teacherId) {
  await createNotification({
    recipientRole: "teacher",
    recipientEmail: teacherId,
    title: "Routine Updated",
    message: `A new ${subjectName} class has been added to your routine for ${classId}.`,
    type: "routine",
    link: "/dashboard/teacher/routine"
  });
}

// 🔔 Student notification
await createNotification({
  recipientRole: "student",
  targetClass: classId,
  title: "New Class Routine",
  message: `A new routine has been added for ${classId}.`,
  type: "routine",
  link: "/dashboard/student/routine"
});

    
    res.status(201).json({ success: true, message: "Routine created successfully", insertedId: result.insertedId });

  } catch (error) {
    console.error("Error creating routine:", error);
    res.status(500).json({ success: false, message: "Failed to create routine" });
  }
});


// 2. GET: Get All Routines (Admin View)

app.get('/api/admin/routine',verifyToken, async (req, res) => {
  try {
    const { classId, day } = req.query;
    let query = {};

    if (classId && classId !== "All") query.classId = classId;
    if (day && day !== "All") query.day = day;

    const routines = await routineCollection
      .find(query)
      .sort({ day: 1, startTime: 1 })
      .toArray();

    res.status(200).json({ success: true, routines });
  } catch (error) {
    console.error("Error fetching routines:", error);
    res.status(500).json({ success: false, message: "Failed to fetch routines" });
  }
});


// 3. PUT: Update Routine Entry
app.put('/api/admin/routine/:id', verifyToken,  async (req, res) => {
  try {
    const { id } = req.params;
    const { teacherId, teacherName, day, subjectName, classId, group, startTime, endTime, roomNo } = req.body;

    const filter = { _id: new ObjectId(id) };
    const updateDoc = {
      $set: {
        teacherId,
        teacherName,
        day,
        subjectName,
        classId,
        group: group || "General",
        startTime,
        endTime,
        roomNo,
        updatedAt: new Date()
      }
    };

    const result = await routineCollection.updateOne(filter, updateDoc);

    if (result.matchedCount === 0) {
      return res.status(404).json({ success: false, message: "Routine entry not found" });
    }

    res.status(200).json({ success: true, message: "Routine updated successfully" });
  } catch (error) {
    console.error("Error updating routine:", error);
    res.status(500).json({ success: false, message: "Failed to update routine" });
  }
});


// 4. DELETE: Remove Routine Entry
app.delete('/api/admin/routine/:id',verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const result = await routineCollection.deleteOne({ _id: new ObjectId(id) });

    if (result.deletedCount === 0) {
      return res.status(404).json({ success: false, message: "Routine entry not found" });
    }

    res.status(200).json({ success: true, message: "Routine deleted successfully" });
  } catch (error) {
    console.error("Error deleting routine:", error);
    res.status(500).json({ success: false, message: "Failed to delete routine" });
  }
});


// ==========================================
// ADMIN FEES & PAYMENT MANAGEMENT APIs
// ==========================================

// ১. POST: নতুন ফি ক্রিয়েট করা

app.post("/api/admin/fees",verifyToken, async (req, res) => {
  try {
    const { title, category, className, group, amount, dueDate } = req.body;

    if (!title || !category || !className || !amount || !dueDate) {
      return res.status(400).json({
        success: false,
        message: "সবগুলো ফিল্ড দেওয়া আবশ্যক"
      });
    }

    const newFee = {
      title,
      category,
      className,
      group: (className === 'Class 9' || className === 'Class 10') ? (group || 'All') : 'General',
      amount: Number(amount),
      dueDate,
      createdAt: new Date()
    };

    const result = await feesCollection.insertOne(newFee);

   await createNotification({
    recipientRole: "student",
    targetClass: className, // যেমন: Class 6
    title: "New Fee Notice",
    message: `${req.body.title || 'Tuition Fee'} payment is now open. Amount: ৳${req.body.amount}`,
    type: "fee",
    link: "/dashboard/student/fees"
  });

    return res.status(201).json({
      success: true,
      message: "ফি সফলভাবে পোস্ট করা হয়েছে",
      insertedId: result.insertedId
    });
  } catch (error) {
    console.error("Create Fee API Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});

// ২. GET: এডমিনের সেট করা সব ফি দেখা
app.get("/api/admin/fees", async (req, res) => {
  try {
    const fees = await feesCollection.find().sort({ createdAt: -1 }).toArray();
    return res.status(200).json({
      success: true,
      data: fees
    });
  } catch (error) {
    console.error("Get Fees API Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});

// ৩. PUT: সেট করা ফি এডিট/আপডেট করা
app.put("/api/admin/fees/:id",verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { title, category, className, group, amount, dueDate } = req.body;
    const updatedFee = {
      title,
      category,
      className,
      group: (className === 'Class 9' || className === 'Class 10') ? (group || 'All') : 'General',
      amount: Number(amount),
      dueDate,
      updatedAt: new Date()
    };

    const result = await feesCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: updatedFee }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({ success: false, message: "ফি পাওয়া যায়নি" });
    }

    return res.status(200).json({
      success: true,
      message: "ফি সফলভাবে আপডেট করা হয়েছে"
    });
  } catch (error) {
    console.error("Update Fee API Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});

// ৪. DELETE:
app.delete("/api/admin/fees/:id",verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const result = await feesCollection.deleteOne({ _id: new ObjectId(id) });

    if (result.deletedCount === 0) {
      return res.status(404).json({ success: false, message: "ফি পাওয়া যায়নি" });
    }

    return res.status(200).json({
      success: true,
      message: "ফি ডিলিট করা হয়েছে"
    });
  } catch (error) {
    console.error("Delete Fee API Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});

// ৫. GET:
app.get("/api/admin/payments", async (req, res) => {
  try {
    const payments = await paymentsCollection.find().sort({ createdAt: -1 }).toArray();

    const chartDataMap = {};
    payments.forEach((payment) => {
      if (payment.status === "Paid") {
        const cls = payment.className || "Unknown";
        chartDataMap[cls] = (chartDataMap[cls] || 0) + Number(payment.amount);
      }
    });

    const pieChartData = Object.keys(chartDataMap).map((className) => ({
      name: className,
      value: chartDataMap[className]
    }));

    return res.status(200).json({
      success: true,
      payments,      
      pieChartData   
    });
  } catch (error) {
    console.error("Get Payments API Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});

// Example: Express.js Backend Route
app.patch('/api/admin/payments/:id', verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body; 

    const result = await paymentsCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: { status: status, paidAt: new Date() } } 
    );

    if (result.modifiedCount > 0) {
      res.send({ success: true, message: "Status updated successfully" });
    } else {
      res.status(400).send({ success: false, message: "No changes made" });
    }
  } catch (error) {
    res.status(500).send({ success: false, message: error.message });
  }
});



// 1. GET SYSTEM SETTINGS & ANALYTICS

app.get('/api/admin/settings', async (req, res) => {
  try {
    const settings = await settingsCollection.findOne({ type: "general_config" });
    
    // Quick Stats Calculation
    const totalUsers = await usersCollection.countDocuments({});
    const totalStudents = await usersCollection.countDocuments({ role: 'student' });
    const totalTeachers = await usersCollection.countDocuments({ role: 'teacher' });
    const blockedUsers = await usersCollection.countDocuments({ status: 'blocked' });

    res.status(200).json({
      success: true,
      settings: settings || {
        instituteName: "Mesra High School",
        academicYear: "2026-2027",
        allowSelfSignup: true,
        maintenanceMode: false,
      },
      stats: { totalUsers, totalStudents, totalTeachers, blockedUsers }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: "Failed to fetch settings" });
  }
});


// 2. UPDATE SYSTEM SETTINGS (PUT)

app.put('/api/admin/settings',verifyToken, async (req, res) => {
  try {
    const { instituteName, academicYear, allowSelfSignup, maintenanceMode } = req.body;

    const filter = { type: "general_config" };
    const updateDoc = {
      $set: {
        type: "general_config",
        instituteName,
        academicYear,
        allowSelfSignup,
        maintenanceMode,
        updatedAt: new Date()
      }
    };
    await settingsCollection.updateOne(filter, updateDoc, { upsert: true });
    res.status(200).json({ success: true, message: "Settings updated successfully!" });
  } catch (error) {
    res.status(500).json({ success: false, message: "Failed to update settings" });
  }
});

// GET: notices (Student & Teacher Dashboard-
app.get('/api/notices',verifyToken, async (req, res) => {
  try {
    const { target } = req.query; // e.g. /api/notices?target=Students
    let query = {};

    if (target) {
      query = { targetAudience: { $in: ["All", target] } };
    }

    const notices = await noticeCollection
      .find(query)
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({ success: true, notices });
  } catch (error) {
    res.status(500).json({ success: false, message: "Failed to fetch notices" });
  }
});
//  (Admin Only)
app.post('/api/admin/notices',verifyToken, async (req, res) => {
  try {
    const { title, description, targetAudience, category } = req.body;

    if (!title || !description) {
      return res.status(400).json({ success: false, message: "Title and description required" });
    }

    const newNotice = {
      title,
      description,
      targetAudience: targetAudience || "All", // "All", "Students", "Teachers"
      category: category || "General",
      date: new Date().toISOString().split("T")[0],
      createdAt: new Date()
    };

    const result = await noticeCollection.insertOne(newNotice);
    await createNotification({
    recipientRole: req.body.targetRole || "student", // student/all
    targetClass: req.body.class || null,
    title: "New Notice Published",
    message: req.body.title,
    type: "notice",
    link: "/dashboard/student/notices"
  });
    res.status(201).json({ success: true, message: "Notice created successfully", result });
  } catch (error) {
    res.status(500).json({ success: false, message: "Failed to create notice" });
  }
});

// PATCH / PUT: নোটিশ আপডেট করা (Admin Only)
app.patch('/api/admin/notices/:id',verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const updateData = req.body;

    const result = await noticeCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: updateData }
    );

    res.status(200).json({ success: true, message: "Notice updated successfully", result });
  } catch (error) {
    res.status(500).json({ success: false, message: "Failed to update notice" });
  }
});


app.delete('/api/admin/notices/:id',verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const result = await noticeCollection.deleteOne({ _id: new ObjectId(id) });

    res.status(200).json({ success: true, message: "Notice deleted successfully", result });
  } catch (error) {
    res.status(500).json({ success: false, message: "Failed to delete notice" });
  }
});



app.get('/api/admin/results', verifyToken, async (req, res) => {
  try {
    const { classId, examType, subjectName, group, search, status } = req.query;

    let query = {};

    if (classId) query.classId = classId.trim();
    if (examType) query.examType = examType.trim();
    if (subjectName) query.subjectName = subjectName.trim();
    if (group && group !== "All") query.group = group.trim();
    if (status && status !== "All") query.status = status.trim();

    if (search) {
      query.$or = [
        { studentName: { $regex: search, $options: "i" } },
        { roll: { $regex: search, $options: "i" } }
      ];
    }

    const results = await marksCollection.find(query).sort({ roll: 1 }).toArray();

    res.status(200).json({
      success: true,
      count: results.length,
      results: results || []
    });

  } catch (error) {
    console.error("Error fetching admin results:", error);
    res.status(500).json({ success: false, message: "Failed to fetch results for admin" });
  }
});

app.patch('/api/admin/results/status', verifyToken, async (req, res) => {
  try {
    const { classId, examType, subjectName, status, editPermitted } = req.body;

    if (!classId || !examType || !subjectName) {
      return res.status(400).json({ success: false, message: "Required filter fields missing" });
    }

    let updateFields = {};
    if (status) updateFields.status = status;
    if (typeof editPermitted === "boolean") updateFields.editPermitted = editPermitted;
    updateFields.updatedAt = new Date();

    const result = await marksCollection.updateMany(
      {
        classId: classId.trim(),
        examType: examType.trim(),
        subjectName: subjectName.trim()
      },
      {
        $set: updateFields
      }
    );

    if (status === "Published") {
      const publishedMarks = await marksCollection.find({
        classId: classId.trim(),
        examType: examType.trim(),
        subjectName: subjectName.trim()
      }).toArray();

      for (const item of publishedMarks) {
        let student = null;
        if (ObjectId.isValid(item.studentId)) {
          student = await usersCollection.findOne({
            $or: [
              { _id: new ObjectId(item.studentId) },
              { studentId: item.studentId }
            ]
          });
        } else {
          student = await usersCollection.findOne({ studentId: item.studentId });
        }

        if (student?.email) {
          await createNotification({
            recipientRole: "student",
            recipientEmail: student.email,
            targetClass: classId,
            title: "Result Published! Check Your Marks",
            message: `Your ${subjectName} marks for ${examType} have been published.`,
            type: "mark",
            link: "/dashboard/student/results" 
          });
        }
      }
    }

    res.status(200).json({
      success: true,
      message: `Status updated successfully! Modified count: ${result.modifiedCount}`
    });

  } catch (error) {
    console.error("Error updating mark status:", error);
    res.status(500).json({ success: false, message: "Failed to update status" });
  }
});

// task 2.1 teacher panel


// 2. POST: Save/Upsert Student Attendance Record
// POST: Save or Update Attendance
app.post("/api/teacher/attendance",verifyToken, async (req, res) => {
  try {
    const { date, classId, group, subject, records, teacherEmail } = req.body;

    if (!date || !classId || !subject || !records || !teacherEmail) {
      return res.status(400).json({ 
        success: false, 
        message: "Missing required fields (date, classId, subject, records, or teacherEmail)" 
      });
    }
    const teacher = await usersCollection.findOne({ email: teacherEmail });

    if (!teacher) {
      return res.status(404).json({ 
        success: false, 
        message: "Teacher account not found in the database" 
      });
    }

    const filter = { date, classId, group, subject,teacherEmail };
    
    const updateDoc = {
      $set: {
        date,
        classId,
        group,
        subject,
        records,
        teacherEmail: teacher.email, // Logged-in teacher email
        teacherName: teacher.name,   // Logged-in teacher actual name (from db)
        updatedAt: new Date()
      }
    };

    // ৪. Attendance Collection-এ Save বা Update করা
    const result = await attendanceCollection.updateOne(filter, updateDoc, { upsert: true });
    await createNotification({
    recipientRole: "admin",
    title: "Student Attendance Submitted",
    message: `Attendance for ${classId} has been submitted by teacher ${teacher.name}.`,
    type: "attendance",
    link: "/dashboard/admin/attendance"
  });

    res.json({ 
      success: true, 
      message: "Attendance recorded successfully",
      data: result 
    });

  } catch (error) {
    console.error("Attendance save error:", error);
    res.status(500).json({ 
      success: false, 
      message: "Internal server error while saving attendance" 
    });
  }
});

app.get('/api/teacher/students', async (req, res) => {
  try {
    const { classId, group } = req.query;

    let query = { role: "student" };

    if (classId) {
      query.class = classId; // e.g. "Class 8", "Class 9"
    }

    if (group) {
      query.group = group; // e.g. "General", "Science", "Arts", "Commerce"
    }

    const students = await usersCollection
      .find(query)
      .toArray();

    res.status(200).json({ success: true, students });
  } catch (error) {
    console.error("Error fetching students:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
});

// task 2.3 

// GET: Fetch Routine for Specific Teacher
// Route: /api/teacher/routine/:teacherEmail

app.get("/api/teacher/routine/:teacherEmail", async (req, res) => {
  try {
    const { teacherEmail } = req.params;
    const { day } = req.query;

    if (!teacherEmail) {
      return res.status(400).json({
        success: false,
        message: "Teacher email is required",
      });
    }

    // Email decode & trim
    const decodedEmail = decodeURIComponent(teacherEmail).trim();

    // Query for MongoDB - matching teacherId with email (Case-Insensitive)
    let query = {
      teacherId: { $regex: new RegExp(`^${decodedEmail}$`, "i") },
    };

    // Filter by day if provided and not "All"
    if (day && day !== "All") {
      query.day = day;
    }

    // Fetch matching routines from collection
    const myRoutines = await routineCollection
      .find(query)
      .sort({ startTime: 1 })
      .toArray();

    res.status(200).json({
      success: true,
      count: myRoutines.length,
      routines: myRoutines,
    });
  } catch (error) {
    console.error("Error fetching teacher routine:", error);
    res.status(500).json({
      success: false,
      message: "Server error while fetching teacher routine",
    });
  }
});

// task 2.4 marks 

// 1. POST: Create or Update (Upsert) Marks


// app.post('/api/teacher/marks', verifyToken, async (req, res) => {
//   try {
//     const { classId, examType, subjectName, marks, teacherEmail } = req.body;
//     if (!classId || !examType || !subjectName || !marks || !Array.isArray(marks) || marks.length === 0) {
//       return res.status(400).json({ success: false, message: "Required fields missing or invalid marks payload" });
//     }

//     if (!teacherEmail) {
//       return res.status(400).json({ success: false, message: "Teacher email is required. Please log in again." });
//     }
//     const teacher = await usersCollection.findOne({ email: teacherEmail });
//     if (!teacher) {
//       return res.status(404).json({ success: false, message: "Teacher account not found in database" });
//     }

//     const existingMark = await marksCollection.findOne({
//       classId,
//       examType,
//       subjectName,
//       status: "Published",
//       editPermitted: { $ne: true }
//     });

//     if (existingMark) {
//       return res.status(403).json({
//         success: false,
//         message: "Marks are already published by admin. Request admin permission to edit."
//       });
//     }

//     // ২. MongoDB Bulk Write Operation
//     const operations = marks.map((item) => ({
//       updateOne: {
//         filter: {
//           studentId: item.studentId,
//           classId,
//           examType,
//           subjectName
//         },
//         update: {
//           $set: {
//             studentId: item.studentId,
//             studentName: item.studentName || "N/A",
//             roll: item.roll || "N/A",
//             group: item.group || "General",
//             classId,
//             examType,
//             subjectName,
//             teacherEmail: teacher.email, 
//             teacherName: teacher.name || "", 
//             obtainedMarks: Number(item.obtainedMarks) || 0,
//             status: "Unpublished",
//             editPermitted: false,
//             updatedAt: new Date()
//           }
//         },
//         upsert: true
//       }
//     }));

//     await marksCollection.bulkWrite(operations);


//     const admins = await usersCollection.find({ role: "admin" }).toArray();
//     for (const admin of admins) {
//       if (admin?.email) {
//         await createNotification({
//           recipientRole: "admin",
//           recipientEmail: admin.email,
//           targetClass: classId,
//           title: "New Marks Submitted ",
//           message: `${teacher.name || "A teacher"} submitted ${subjectName} marks for ${classId} (${examType}) for review.`,
//           type: "mark_submission",
//           link: "/dashboard/admin/results" 
//         });
//       }
//     }

//     res.status(200).json({ success: true, message: "Marks saved/updated successfully!" });
//   } catch (error) {
//     console.error("Error saving marks:", error);
//     res.status(500).json({ success: false, message: "Failed to save marks" });
//   }
// });


app.post('/api/teacher/marks', verifyToken, async (req, res) => {
  try {
    const { classId, examType, subjectName, marks, teacherEmail } = req.body;
    
    if (!classId || !examType || !subjectName || !marks || !Array.isArray(marks) || marks.length === 0) {
      return res.status(400).json({ success: false, message: "Required fields missing or invalid marks payload" });
    }

    if (!teacherEmail) {
      return res.status(400).json({ success: false, message: "Teacher email is required. Please log in again." });
    }

    const teacher = await usersCollection.findOne({ email: teacherEmail });
    if (!teacher) {
      return res.status(404).json({ success: false, message: "Teacher account not found in database" });
    }

    // ১. সিকিউরিটি চেক: রুটিনে সত্যিই টিচারের এই ক্লাসে এই সাবজেক্ট অ্যাসাইন করা আছে কিনা
    const classRegex = new RegExp(`^${classId.trim()}$`, "i");
    const subjectRegex = new RegExp(`^${subjectName.trim()}$`, "i");

    const assignedRoutine = await routineCollection.findOne({
      classId: classRegex,
      subjectName: subjectRegex,
      $or: [
        { teacherId: teacher.email },
        { teacherEmail: teacher.email }
      ]
    });

    if (!assignedRoutine) {
      return res.status(403).json({
        success: false,
        message: `You are not assigned to teach ${subjectName} for ${classId} in the class routine.`
      });
    }

    // ২. এডমিন অলরেডি মার্কস পাবলিশ করে থাকলে এবং এডিট পারমিশন না থাকলে ব্লক করা
    const existingMark = await marksCollection.findOne({
      classId,
      examType,
      subjectName,
      status: "Published",
      editPermitted: { $ne: true }
    });

    if (existingMark) {
      return res.status(403).json({
        success: false,
        message: "Marks are already published by admin. Request admin permission to edit."
      });
    }

    // ৩. MongoDB Bulk Write Operation
    const operations = marks.map((item) => ({
      updateOne: {
        filter: {
          studentId: item.studentId,
          classId,
          examType,
          subjectName
        },
        update: {
          $set: {
            studentId: item.studentId,
            studentName: item.studentName || "N/A",
            roll: item.roll || "N/A",
            group: item.group || "General",
            classId,
            examType,
            subjectName,
            teacherEmail: teacher.email, 
            teacherName: teacher.name || "", 
            obtainedMarks: Number(item.obtainedMarks) || 0,
            status: "Unpublished",
            editPermitted: false,
            updatedAt: new Date()
          }
        },
        upsert: true
      }
    }));

    await marksCollection.bulkWrite(operations);

    // ৪. এডমিনদের নোটিফিকেশন পাঠানো
    const admins = await usersCollection.find({ role: "admin" }).toArray();
    for (const admin of admins) {
      if (admin?.email) {
        await createNotification({
          recipientRole: "admin",
          recipientEmail: admin.email,
          targetClass: classId,
          title: "New Marks Submitted",
          message: `${teacher.name || "A teacher"} submitted ${subjectName} marks for ${classId} (${examType}) for review.`,
          type: "mark_submission",
          link: "/dashboard/admin/results" 
        });
      }
    }

    res.status(200).json({ success: true, message: "Marks saved/updated successfully!" });
  } catch (error) {
    console.error("Error saving marks:", error);
    res.status(500).json({ success: false, message: "Failed to save marks" });
  }
});




// 2. GET: Read Marks (Filters: Class, Exam, Subject)

app.get('/api/teacher/marks', async (req, res) => {
  try {
    const { classId, examType, subjectName } = req.query;
    const query = {};

    if (classId) query.classId = classId;
    if (examType) query.examType = examType;
    if (subjectName) query.subjectName = subjectName;

    const existingMarks = await marksCollection.find(query).toArray();
    res.status(200).json({ success: true, marks: existingMarks });
  } catch (error) {
    console.error("Error fetching marks:", error);
    res.status(500).json({ success: false, message: "Failed to fetch marks" });
  }
});

app.get('/api/routine/subjects', async (req, res) => {
  try {
    const { classId, teacherEmail } = req.query;
    const query = {};

    if (classId) {
      query.classId = new RegExp(`^${classId.trim()}$`, "i");
    }

    if (teacherEmail) {
      query.teacherId = teacherEmail.trim();
    }

    const pipeline = [
      { $match: query },
      { $group: { _id: "$subjectName" } }
    ];

    const result = await routineCollection.aggregate(pipeline).toArray();
    const subjects = result.map(item => item._id).filter(Boolean);

    res.status(200).json({
      success: true,
      subjects: subjects || []
    });
  } catch (error) {
    console.error("Error fetching routine subjects:", error);
    res.status(500).json({ 
      success: false, 
      message: "Failed to fetch routine subjects" 
    });
  }
});

app.delete('/api/teacher/marks',verifyToken, async (req, res) => {
  try {
    const { classId, examType, subjectName } = req.query;

    if (!classId || !examType || !subjectName) {
      return res.status(400).json({ success: false, message: "Class, Exam Type, and Subject are required" });
    }

    const result = await marksCollection.deleteMany({ classId, examType, subjectName });
    res.status(200).json({ success: true, message: "Marks deleted successfully!", deletedCount: result.deletedCount });
  } catch (error) {
    console.error("Error deleting marks:", error);
    res.status(500).json({ success: false, message: "Failed to delete marks" });
  }
});



// TEACHER ASSIGNMENT MANAGEMENT APIs
// ১. POST: Teacher Assignment Publish API

app.post("/api/teacher/assignments",verifyToken, async (req, res) => {
  try {
    const { 
      title, 
      subject, 
      classId, 
      group, 
      description, 
      deadline, 
      teacherEmail, 
      teacherName 
    } = req.body;
    if (!title || !subject || !classId || !deadline || !teacherEmail) {
      return res.status(400).json({ 
        success: false, 
        message: "Required fields: title, subject, classId, deadline, teacherEmail" 
      });
    }

    const newAssignment = {
      title,
      subject,
      classId,
      group: group || "General",
      description: description || "",
      deadline: new Date(deadline), // ISO Date Format
      teacherEmail,
      teacherName: teacherName || "Teacher",
      createdAt: new Date(),
      updatedAt: new Date()
    };

    const result = await assignmentsCollection.insertOne(newAssignment);
    const formattedDeadline = new Date(deadline).toLocaleDateString();

    await createNotification({
      recipientRole: "student",
      targetClass: classId,                   
      targetGroup: group || "General",        
      title: "New Assignment",
      message: `${subject}: ${title}. Submission deadline: ${formattedDeadline}`,
      type: "assignment",
      link: "/dashboard/student/assignments"
    });
    return res.status(201).json({
      success: true,
      message: "Assignment published successfully!",
      assignmentId: result.insertedId
    });

  } catch (error) {
    console.error("Teacher Publish Assignment API Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});

// ২. GET: Teacher Posted Assignments List API
app.get("/api/teacher/assignments", async (req, res) => {
  try {
    const { teacherEmail } = req.query;

    if (!teacherEmail) {
      return res.status(400).json({ success: false, message: "Teacher email is required" });
    }
    const assignments = await assignmentsCollection
      .find({ teacherEmail })
      .sort({ createdAt: -1 })
      .toArray();
    const assignmentsWithStats = await Promise.all(
      assignments.map(async (item) => {
        const totalSubmissions = await submissionsCollection.countDocuments({
          assignmentId: item._id.toString()
        });

        return {
          id: item._id,
          title: item.title,
          subject: item.subject,
          classId: item.classId,
          group: item.group,
          description: item.description,
          deadline: item.deadline,
          createdAt: item.createdAt,
          totalSubmissions
        };
      })
    );

    return res.status(200).json({
      success: true,
      data: assignmentsWithStats
    });

  } catch (error) {
    console.error("Teacher Fetch Assignments API Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});


// PUT: Teacher Update Assignment API
app.put("/api/teacher/assignments/:id",verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { title, subject, classId, group, description, deadline } = req.body;
    const { ObjectId } = require("mongodb");

    if (!title || !subject || !classId || !deadline) {
      return res.status(400).json({ 
        success: false, 
        message: "Required fields: title, subject, classId, deadline" 
      });
    }

    const updatedData = {
      title,
      subject,
      classId,
      group: group || "General",
      description: description || "",
      deadline: new Date(deadline),
      updatedAt: new Date()
    };

    const result = await assignmentsCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: updatedData }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({ success: false, message: "Assignment not found" });
    }

    return res.status(200).json({
      success: true,
      message: "Assignment updated successfully!"
    });

  } catch (error) {
    console.error("Teacher Update Assignment API Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});

// ৩. DELETE: Teacher Assignment Delete API
app.delete("/api/teacher/assignments/:id",verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
  
    const result = await assignmentsCollection.deleteOne({ _id: new ObjectId(id) });

    if (result.deletedCount === 0) {
      return res.status(404).json({ success: false, message: "Assignment not found" });
    }

    await submissionsCollection.deleteMany({ assignmentId: id });

    return res.status(200).json({
      success: true,
      message: "Assignment and related submissions deleted successfully!"
    });

  } catch (error) {
    console.error("Teacher Delete Assignment API Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});



// app.get('/api/teacher/dashboard-stats', async (req, res) => {
//   try {
//     const { email } = req.query;

//     if (!email) {
//       return res.status(400).json({
//         success: false,
//         message: "Teacher email is required"
//       });
//     }
//     // 1. Today's Classes
//     const todayName = new Date().toLocaleDateString('en-US', {
//       weekday: 'long'
//     });

//     let todaysClasses = 0;

//     if (typeof routineCollection !== "undefined") {
//       todaysClasses = await routineCollection.countDocuments({
//         teacherId: email,
//         day: todayName
//       });
//     }
//     // 2. Total Students

//     let totalStudents = 0;

//     if (typeof usersCollection !== "undefined") {
//       totalStudents = await usersCollection.countDocuments({
//         role: "student"
//       });
//     }
//     // ================================
//     // 3. Today's Attendance Status
//     let isAttendanceTaken = false;

//     if (typeof attendanceCollection !== "undefined") {
//       const todayStr = new Date().toISOString().split('T')[0];

//       const todayAttendance =
//         await attendanceCollection.findOne({
//           teacherEmail: email,
//           date: todayStr
//         });

//       isAttendanceTaken = !!todayAttendance;
//     }
//     // 4. Pending Marks
//     let pendingMarks = 0;

//     if (
//       typeof marksCollection !== "undefined" &&
//       typeof routineCollection !== "undefined"
//     ) {

//       // Get teacher's assigned routines
//       const teacherRoutines = await routineCollection
//         .find({
//           teacherId: email
//         })
//         .project({
//           classId: 1,
//           className: 1,
//           subjectName: 1
//         })
//         .toArray();


//       // --------------------------------
//       // Create unique Class + Subject
//       // combinations
//       const assignedSubjects = new Set();

//       teacherRoutines.forEach((routine) => {

//         const className =
//           routine.classId ||
//           routine.className;

//         const subjectName =
//           routine.subjectName;

//         if (className && subjectName) {
//           assignedSubjects.add(
//             `${className}|||${subjectName}`
//           );
//         }
//       });


//       // Exams that teacher needs to submit
//       const examTypes = [
//         "First Term",
//         "Midterm",
//         "Final Exam"
//       ];
//       const submittedMarks = await marksCollection
//         .find({
//           teacherEmail: email
//         })
//         .project({
//           classId: 1,
//           subjectName: 1,
//           examType: 1
//         })
//         .toArray();
//       // Create Set of submitted
//       // Class + Subject + Exam
//       const submittedSet = new Set();
//       submittedMarks.forEach((mark) => {

//         if (
//           mark.classId &&
//           mark.subjectName &&
//           mark.examType
//         ) {

//           submittedSet.add(
//             `${mark.classId}|||${mark.subjectName}|||${mark.examType}`
//           );

//         }
//       });
//       // --------------------------------
//       // Calculate Pending
//       assignedSubjects.forEach((assignment) => {

//         const [className, subjectName] =
//           assignment.split("|||");

//         examTypes.forEach((examType) => {

//           const key =
//             `${className}|||${subjectName}|||${examType}`;

//           if (!submittedSet.has(key)) {
//             pendingMarks++;
//           }

//         });

//       });

//     }
//  // ================================
//     // Final Response
//     res.status(200).json({
//       success: true,

//       stats: {
//         todaysClasses,
//         totalStudents,
//         pendingMarks,
//         isAttendanceTaken
//       }
//     });

//   } catch (error) {

//     console.error(
//       "Teacher Dashboard Stats Error:",
//       error
//     );

//     res.status(500).json({
//       success: false,
//       message: "Failed to fetch dashboard stats",
//       error: error.message
//     });

//   }
// });




//  my students list for teacher
 

app.get('/api/teacher/dashboard-stats', async (req, res) => {
  try {
    const { email } = req.query;

    if (!email) {
      return res.status(400).json({
        success: false,
        message: "Teacher email is required"
      });
    }

    // 1. Today's Classes
    const todayName = new Date().toLocaleDateString('en-US', {
      weekday: 'long'
    });

    let todaysClasses = 0;

    if (typeof routineCollection !== "undefined") {
      todaysClasses = await routineCollection.countDocuments({
        teacherId: email,
        day: todayName
      });
    }

    let totalStudents = 0;

    if (typeof usersCollection !== "undefined" && typeof routineCollection !== "undefined") {
      const teacherRoutines = await routineCollection
        .find({ teacherId: email })
        .project({ classId: 1, group: 1 })
        .toArray();

      const classGroupFilters = [];
      const checkedCombinations = new Set();

      teacherRoutines.forEach((routine) => {
        if (routine.classId) {
          const comboKey = `${routine.classId}_${routine.group || "General"}`;
          if (!checkedCombinations.has(comboKey)) {
            checkedCombinations.add(comboKey);
            const filterObj = { 
              role: "student",
              $or: [
                { classId: routine.classId },
                { class: routine.classId }
              ]
            };
            if (routine.group) {
              filterObj.group = routine.group;
            }
            classGroupFilters.push(filterObj);
          }
        }
      });

      if (classGroupFilters.length > 0) {
        totalStudents = await usersCollection.countDocuments({
          $or: classGroupFilters
        });
      }
    }

    // ================================
    // 3. Today's Attendance Status
    let isAttendanceTaken = false;

    if (typeof attendanceCollection !== "undefined") {
      const todayStr = new Date().toISOString().split('T')[0];

      const todayAttendance =
        await attendanceCollection.findOne({
          teacherEmail: email,
          date: todayStr
        });

      isAttendanceTaken = !!todayAttendance;
    }

    // 4. Pending Marks
    let pendingMarks = 0;

    if (
      typeof marksCollection !== "undefined" &&
      typeof routineCollection !== "undefined"
    ) {

      // Get teacher's assigned routines
      const teacherRoutines = await routineCollection
        .find({
          teacherId: email
        })
        .project({
          classId: 1,
          className: 1,
          subjectName: 1
        })
        .toArray();

      // --------------------------------
      // Create unique Class + Subject combinations
      const assignedSubjects = new Set();

      teacherRoutines.forEach((routine) => {
        const className =
          routine.classId ||
          routine.className;

        const subjectName =
          routine.subjectName;

        if (className && subjectName) {
          assignedSubjects.add(
            `${className}|||${subjectName}`
          );
        }
      });

      // Exams that teacher needs to submit
      const examTypes = [
        "First Term",
        "Midterm",
        "Final Exam"
      ];
      
      const submittedMarks = await marksCollection
        .find({
          teacherEmail: email
        })
        .project({
          classId: 1,
          subjectName: 1,
          examType: 1
        })
        .toArray();

      // Create Set of submitted Class + Subject + Exam
      const submittedSet = new Set();
      submittedMarks.forEach((mark) => {
        if (
          mark.classId &&
          mark.subjectName &&
          mark.examType
        ) {
          submittedSet.add(
            `${mark.classId}|||${mark.subjectName}|||${mark.examType}`
          );
        }
      });

      // --------------------------------
      // Calculate Pending
      assignedSubjects.forEach((assignment) => {
        const [className, subjectName] =
          assignment.split("|||");

        examTypes.forEach((examType) => {
          const key =
            `${className}|||${subjectName}|||${examType}`;

          if (!submittedSet.has(key)) {
            pendingMarks++;
          }
        });
      });
    }

    // ================================
    // Final Response
    res.status(200).json({
      success: true,
      stats: {
        todaysClasses,
        totalStudents,
        pendingMarks,
        isAttendanceTaken
      }
    });

  } catch (error) {
    console.error(
      "Teacher Dashboard Stats Error:",
      error
    );

    res.status(500).json({
      success: false,
      message: "Failed to fetch dashboard stats",
      error: error.message
    });
  }
});


app.get('/api/teacher/my-students',verifyToken, async (req, res) => {
  try {
    const { teacherEmail } = req.query;

    if (!teacherEmail) {
      return res.status(400).json({ success: false, message: "Teacher email is required" });
    }

    const teacherRoutines = await routineCollection.find({ teacherId: teacherEmail }).toArray();

    if (!teacherRoutines || teacherRoutines.length === 0) {
      return res.json({ 
        success: true, 
        students: [], 
        assignedClasses: [] 
      });
    }
    const classGroupFilters = [];
    const uniqueClassesSet = new Set();

    teacherRoutines.forEach(routine => {
      if (routine.classId) {
        uniqueClassesSet.add(routine.classId);
      
        const exists = classGroupFilters.some(
          item => item.class === routine.classId && item.group === routine.group
        );

        if (!exists) {
          const filterObj = { class: routine.classId };
          if (routine.group) {
            filterObj.group = routine.group;
          }
          classGroupFilters.push(filterObj);
        }
      }
    });
    let students = [];
    if (classGroupFilters.length > 0) {
      students = await usersCollection.find({
        role: "student",
        $or: classGroupFilters
      }).toArray();
    }

    res.json({
      success: true,
      assignedClasses: Array.from(uniqueClassesSet), // ["Class 8", ...]
      students: students
    });

  } catch (error) {
    console.error("Error fetching teacher's students:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
});

// GET: Teacher Fetch Submissions for a Specific Assignment
app.get("/api/teacher/assignments/:id/submissions",verifyToken, async (req, res) => {
  try {
    const { id } = req.params;

    // Check if assignment exists
    const submissions = await submissionsCollection
      .find({ assignmentId: id })
      .sort({ submittedAt: -1 })
      .toArray();

    return res.status(200).json({
      success: true,
      data: submissions
    });

  } catch (error) {
    console.error("Fetch Assignment Submissions API Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});




app.get('/api/teacher/attendance-status',verifyToken, async (req, res) => {
  try {
    const { teacherEmail } = req.query;
    if (!teacherEmail) {
      return res.status(400).json({ success: false, message: "Teacher email required" });
    }
    const today = new Date().toISOString().split('T')[0];

    const attendanceRecord = await teacherAttendanceCollection.findOne({
      teacherId: teacherEmail,
      date: today
    });

    if (attendanceRecord) {
      return res.json({
        success: true,
        hasCheckedIn: true,
        attendance: attendanceRecord
      });
    }

    res.json({
      success: true,
      hasCheckedIn: false,
      attendance: null
    });
  } catch (error) {
    console.error("Error fetching attendance status:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
});

// ২. API
app.post('/api/teacher/check-in',verifyToken, async (req, res) => {
  try {
    const { teacherEmail, teacherName } = req.body;

    if (!teacherEmail || !teacherName) {
      return res.status(400).json({ success: false, message: "Missing required fields" });
    }

    const now = new Date();
    const today = now.toISOString().split('T')[0]; // "2026-09-13"
    
    //  (As: "08:15 AM")
    const formattedTime = now.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    });
    const existingCheckIn = await teacherAttendanceCollection.findOne({
      teacherId: teacherEmail,
      date: today
    });

    if (existingCheckIn) {
      return res.status(400).json({ 
        success: false, 
        message: "You have already checked in today!" 
      });
    }

    const currentHour = now.getHours();
    const currentMinute = now.getMinutes();
    let attendanceStatus = "Present";

    if (currentHour > 9 || (currentHour === 9 && currentMinute > 0)) {
      attendanceStatus = "Late";
    }

    const newAttendance = {
      teacherId: teacherEmail,
      teacherName: teacherName,
      date: today,
      inTime: formattedTime,
      status: attendanceStatus,
      createdAt: now
    };

    const result = await teacherAttendanceCollection.insertOne(newAttendance);
    await createNotification({
    recipientRole: "admin",
    title: "Teacher Self Attendance Logged",
    message: `Teacher ${req.body.teacherName} recorded attendance for today.`,
    type: "attendance",
    link: "/dashboard/admin/attendance"
  });
    res.status(201).json({
      success: true,
      message: `Checked in successfully as ${attendanceStatus}!`,
      attendance: { ...newAttendance, _id: result.insertedId }
    });

  } catch (error) {
    console.error("Error during check-in:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
});

// GET: Student Dashboard Overview API
app.get("/api/student/dashboard",verifyToken, async (req, res) => {
  try {
    const { email } = req.query;

    if (!email) {
      return res.status(400).json({ 
        success: false, 
        message: "Student email is required" 
      });
    }

    const student = await usersCollection.findOne({ email, role: "student" });
    if (!student) {
      return res.status(404).json({ 
        success: false, 
        message: "Student profile not found" 
      });
    }

    const { _id, studentId, class: userClass, classId, group, name } = student;
    const currentClass = classId || userClass; // classId অথবা class যেটিই অবজেক্টে থাকুক

    const attendanceQuery = {
      $or: [{ classId: currentClass }, { class: currentClass }]
    };
    if (group) attendanceQuery.group = group;

    const attendanceRecords = await attendanceCollection.find(attendanceQuery).toArray();

    let totalClasses = 0;
    let presentCount = 0;

    attendanceRecords.forEach((record) => {
      const match = record.students?.find(
        (s) => s.studentId?.toString() === studentId?.toString() || s.studentId?.toString() === _id.toString()
      );
      if (match) {
        totalClasses += 1;
        if (match.status === "Present") presentCount += 1;
      }
    });

    const attendancePercentage = totalClasses > 0 
      ? Math.round((presentCount / totalClasses) * 100) 
      : 0;
    const todayName = new Date().toLocaleDateString("en-US", { weekday: "long" });
    
    const routineQuery = { 
      day: todayName,
      $or: [{ classId: currentClass }, { class: currentClass }]
    };
    if (group) routineQuery.group = group;

    const todayClasses = await routineCollection
      .find(routineQuery)
      .sort({ startTime: 1 })
      .toArray();
    const notices = await noticeCollection
      .find({
        $or: [
          { targetAudience: "All" }, 
          { targetAudience: "Students" }, 
          { classId: currentClass },
          { class: currentClass }
        ]
      })
      .sort({ createdAt: -1 })
      .limit(3)
      .toArray();

    // 5. রেসপন্স পাঠানো
    return res.status(200).json({
      success: true,
      data: {
        profile: { 
          name, 
          studentId: studentId || "N/A", 
          class: currentClass, 
          group: group || "General" 
        },
        stats: { 
          attendancePercentage, 
          presentCount, 
          totalClasses 
        },
        todayClasses: todayClasses.map((c) => ({
          id: c._id,
          subjectName: c.subjectName,
          teacherName: c.teacherName || "Instructor",
          startTime: c.startTime,
          endTime: c.endTime,
          roomNo: c.roomNo || "N/A"
        })),
        notices: notices.map((n) => ({
          id: n._id,
          title: n.title,
          description: n.description,
          category: n.category || "General",
          date: new Date(n.createdAt).toLocaleDateString("en-US", { 
            month: "short", 
            day: "numeric" 
          })
        }))
      }
    });

  } catch (error) {
    console.error("Student Dashboard API Error:", error);
    return res.status(500).json({ 
      success: false, 
      message: "Internal server error" 
    });
  }
});
// GET: Student Full Routine API
app.get("/api/student/routine",verifyToken, async (req, res) => {
  try {
    const { email } = req.query;

    if (!email) {
      return res.status(400).json({ success: false, message: "Email is required" });
    }

    // ১. user collection 
    const student = await usersCollection.findOne({ email, role: "student" });
    if (!student) {
      return res.status(404).json({ success: false, message: "Student profile not found" });
    }

    const currentClass = student.classId || student.class;
    const group = student.group;

    // ২. routine collection 
    const routineQuery = {
      $or: [{ classId: currentClass }, { class: currentClass }]
    };
    if (group) routineQuery.group = group;

    const allRoutines = await routineCollection
      .find(routineQuery)
      .sort({ startTime: 1 })
      .toArray();
    const daysOrder = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    
    const weeklyRoutine = daysOrder.map((day) => {
      const classesForDay = allRoutines
        .filter((r) => r.day === day)
        .map((c) => ({
          id: c._id,
          subjectName: c.subjectName,
          teacherName: c.teacherName || "Instructor",
          startTime: c.startTime,
          endTime: c.endTime,
          roomNo: c.roomNo || "N/A"
        }));

      return {
        day,
        classes: classesForDay
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        className: currentClass,
        group: group || "General",
        weeklyRoutine
      }
    });

  } catch (error) {
    console.error("Student Routine API Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});

// GET: Student Full Attendance API
// GET: Student Attendance API
app.get("/api/student/attendance",verifyToken, async (req, res) => {
  try {
    const { email } = req.query;

    if (!email) {
      return res.status(400).json({ success: false, message: "Email is required" });
    }

    // ১. user collection 
    const student = await usersCollection.findOne({ email, role: "student" });
    if (!student) {
      return res.status(404).json({ success: false, message: "Student profile not found" });
    }

    const { _id, studentId, class: userClass, classId, group } = student;
    const currentClass = classId || userClass;

    // ২. attendance collection 
    const attendanceQuery = {
      $or: [{ classId: currentClass }, { class: currentClass }]
    };
    if (group) attendanceQuery.group = group;

    const allRecords = await attendanceCollection.find(attendanceQuery).toArray();

    let totalClassesAll = 0;
    let presentClassesAll = 0;
    const subjectWiseMap = {};
    const recentLogs = [];

    allRecords.forEach((record) => {
      const studentList = record.records || record.students || [];
      const match = studentList.find(
        (s) => s.studentId?.toString() === studentId?.toString() || s.studentId?.toString() === _id.toString()
      );

      if (match) {
        totalClassesAll += 1;
        const isPresent = match.status === "Present";
        if (isPresent) presentClassesAll += 1;
        const subName = record.subject || record.subjectName || "General";
        if (!subjectWiseMap[subName]) {
          subjectWiseMap[subName] = { subjectName: subName, total: 0, present: 0 };
        }
        subjectWiseMap[subName].total += 1;
        if (isPresent) subjectWiseMap[subName].present += 1;
        recentLogs.push({
          id: record._id,
          date: record.date || new Date(record.updatedAt || record.createdAt).toISOString().split("T")[0],
          subjectName: subName,
          status: match.status,
          teacherName: record.teacherName || match.teacherName || "Instructor"
        });
      }
    });

    const overallPercentage = totalClassesAll > 0 
      ? Math.round((presentClassesAll / totalClassesAll) * 100) 
      : 0;

    const subjectWiseStats = Object.values(subjectWiseMap).map((sub) => ({
      subjectName: sub.subjectName,
      total: sub.total,
      present: sub.present,
      percentage: sub.total > 0 ? Math.round((sub.present / sub.total) * 100) : 0
    }));
    recentLogs.sort((a, b) => new Date(b.date) - new Date(a.date));

    return res.status(200).json({
      success: true,
      data: {
        overall: {
          totalClasses: totalClassesAll,
          presentCount: presentClassesAll,
          absentCount: totalClassesAll - presentClassesAll,
          percentage: overallPercentage
        },
        subjectWiseStats,
        recentLogs
      }
    });

  } catch (error) {
    console.error("Student Attendance API Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});

// GET: Student Exam Results API


// GET: Student Exam Results API
app.get("/api/student/results", verifyToken, async (req, res) => {
  try {
    const { email } = req.query;

    if (!email) {
      return res.status(400).json({ success: false, message: "Email is required" });
    }

    // ১. user collection 
    const student = await usersCollection.findOne({ email, role: "student" });
    if (!student) {
      return res.status(404).json({ success: false, message: "Student profile not found" });
    }

    const { _id, studentId, class: userClass, classId } = student;
    const currentClass = classId || userClass;

    const markRecords = await marksCollection
      .find({
        status: "Published", 
        $or: [
          { studentId: studentId?.toString() },
          { studentId: _id?.toString() }
        ]
      })
      .toArray();

    // ৩. examType অনুযায়ী গ্রুপ করা
    const examMap = {};

    markRecords.forEach((record) => {
      const examName = record.examType || record.examName || record.term || "Final Exam";
      const subjectName = record.subjectName || record.subject || "Subject";
      const obtainedMarks = Number(record.obtainedMarks || record.marks || 0);
      const totalMarks = Number(record.totalMarks || 100);

      // Grade & Point calculate logic
      const calculateGrade = (score, max) => {
        const percentage = (score / max) * 100;
        if (percentage >= 80) return { grade: "A+", point: 5.0 };
        if (percentage >= 70) return { grade: "A", point: 4.0 };
        if (percentage >= 60) return { grade: "A-", point: 3.5 };
        if (percentage >= 50) return { grade: "B", point: 3.0 };
        if (percentage >= 40) return { grade: "C", point: 2.0 };
        if (percentage >= 33) return { grade: "D", point: 1.0 };
        return { grade: "F", point: 0.0 };
      };

      const { grade, point } = calculateGrade(obtainedMarks, totalMarks);

      if (!examMap[examName]) {
        examMap[examName] = {
          examName,
          subjects: []
        };
      }

      examMap[examName].subjects.push({
        id: record._id,
        subjectName,
        obtainedMarks,
        totalMarks,
        grade,
        point
      });
    });


    const examResults = Object.values(examMap).map((exam) => {
      const totalPoints = exam.subjects.reduce((sum, s) => sum + s.point, 0);
      const hasFailed = exam.subjects.some((s) => s.grade === "F");
      const gpa = hasFailed || exam.subjects.length === 0 
        ? "0.00 (F)" 
        : (totalPoints / exam.subjects.length).toFixed(2);

      return {
        examName: exam.examName,
        gpa,
        subjects: exam.subjects
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        className: currentClass,
        examResults
      }
    });

  } catch (error) {
    console.error("Student Results API Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});


// STUDENT ASSIGNMENT APIs
// ১. GET: Student Assignments List with Status
app.get("/api/student/assignments",verifyToken, async (req, res) => {
  try {
    const { email } = req.query;

    if (!email) {
      return res.status(400).json({ success: false, message: "Email is required" });
    }
    const student = await usersCollection.findOne({ email, role: "student" });
    if (!student) {
      return res.status(404).json({ success: false, message: "Student profile not found" });
    }

    const currentClass = student.classId || student.class;
    const studentGroup = student.group || "General";

    const assignmentQuery = {
      $or: [{ classId: currentClass }, { class: currentClass }]
    };

    if (currentClass === "Class 9" || currentClass === "Class 10") {
      assignmentQuery.group = studentGroup;
    }

    const assignments = await assignmentsCollection
      .find(assignmentQuery)
      .sort({ createdAt: -1 })
      .toArray();

    const studentIdStr = student.studentId?.toString() || student._id.toString();

    
    const assignmentsWithStatus = await Promise.all(
      assignments.map(async (item) => {
        const submission = await submissionsCollection.findOne({
          assignmentId: item._id.toString(),
          $or: [{ studentId: studentIdStr }, { studentEmail: email }]
        });

        const now = new Date();
        const deadline = new Date(item.deadline);

        let status = "Pending";
        if (submission) {
          status = submission.status || "Submitted";
        } else if (now > deadline) {
          status = "Late";
        }

        return {
          id: item._id,
          title: item.title,
          subject: item.subject,
          teacherName: item.teacherName || "Instructor",
          description: item.description,
          deadline: item.deadline,
          status, // Pending | Submitted | Late | Completed
          submission: submission
            ? {
                submissionText: submission.submissionText,
                fileUrl: submission.fileUrl,
                submittedAt: submission.submittedAt,
                marks: submission.marks
              }
            : null
        };
      })
    );

    return res.status(200).json({
      success: true,
      data: assignmentsWithStatus
    });

  } catch (error) {
    console.error("Student Assignments API Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});

// ২. POST: Submit Assignment Solution
app.post("/api/student/assignments/submit",verifyToken, async (req, res) => {
  try {
    const { assignmentId, studentEmail, submissionText, fileUrl } = req.body;

    if (!assignmentId || !studentEmail || (!submissionText && !fileUrl)) {
      return res.status(400).json({
        success: false,
        message: "Assignment ID, student email, and answer text/file link are required"
      });
    }

    const student = await usersCollection.findOne({ email: studentEmail, role: "student" });
    if (!student) {
      return res.status(404).json({ success: false, message: "Student profile not found" });
    }

    const assignment = await assignmentsCollection.findOne({ _id: new (require("mongodb").ObjectId)(assignmentId) });
    if (!assignment) {
      return res.status(404).json({ success: false, message: "Assignment not found" });
    }

    const now = new Date();
    const deadline = new Date(assignment.deadline);
    const isLate = now > deadline;

    const studentIdStr = student.studentId?.toString() || student._id.toString();

    const submissionData = {
      assignmentId,
      studentId: studentIdStr,
      studentEmail,
      studentName: student.name || "Student",
      submissionText: submissionText || "",
      fileUrl: fileUrl || "",
      submittedAt: now,
      status: isLate ? "Late" : "Submitted",
      marks: null
    };
    await submissionsCollection.updateOne(
      { assignmentId, $or: [{ studentId: studentIdStr }, { studentEmail }] },
      { $set: submissionData },
      { upsert: true }
    );
    await createNotification({
   recipientRole: "teacher",
      recipientEmail: assignment.teacherEmail, 
      targetClass: assignment.classId || null,
      targetGroup: assignment.group || null,
      title: "Assignment Submitted",
      message: `Student ${student.name || "Student"} (ID: ${studentIdStr}) submitted assignment for ${assignment.subject || assignment.title}.`,
      type: "submission",
      link: "/dashboard/teacher/assignments"
  });

    return res.status(200).json({
      success: true,
      message: isLate
        ? "Assignment submitted (Marked as Late)"
        : "Assignment submitted successfully!"
    });

  } catch (error) {
    console.error("Student Submit Assignment API Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});



// STUDENT FEES & PAYMENT APIs
// ১. Secure Endpoint: GET /api/student/fees
app.get("/api/student/fees", verifyToken, async (req, res) => {
  try {
    const userEmail = req.user?.email; 
    const student = await usersCollection.findOne({ email: userEmail });

    if (!student || !student.class) {
      return res.status(400).json({ 
        success: false, 
        message: "Student academic profile not updated yet." 
      });
    }

    const { class: studentClass, group: studentGroup } = student;
    let query = { className: studentClass };

    if (studentClass === "Class 9" || studentClass === "Class 10") {
      if (studentGroup) {
        query.group = { $in: [studentGroup, "All"] };
      }
    } else {
      query.group = { $in: ["General", "All", "N/A"] };
    }

    const fees = await feesCollection.find(query).sort({ createdAt: -1 }).toArray();

    return res.status(200).json({
      success: true,
      studentInfo: {
        name: student.name,
        class: studentClass,
        group: studentGroup || "General",
        studentId: student.studentId || "N/A",
        roll: student.roll || "N/A"
      },
      data: fees
    });
  } catch (error) {
    console.error("Student Get Fees Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});


// ৮. New Secure Endpoint: GET /api/student/payments (Payment History)
app.get("/api/student/payments", verifyToken, async (req, res) => {
  try {
    const userEmail = req.user?.email;
    const payments = await paymentsCollection.find({ studentEmail: userEmail }).sort({ createdAt: -1 }).toArray();

    return res.status(200).json({
      success: true,
      data: payments
    });
  } catch (error) {
    console.error("Student Payments History Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});


// ৯. New Secure Endpoint: GET /api/student/summary (Fee Summary & Category Breakdown)
app.get("/api/student/summary", verifyToken, async (req, res) => {
  try {
    const userEmail = req.user?.email;
    const student = await usersCollection.findOne({ email: userEmail });

    if (!student || !student.class) {
      return res.status(400).json({ success: false, message: "Student profile not found." });
    }

    const { class: studentClass, group: studentGroup } = student;
    let query = { className: studentClass };

    if (studentClass === "Class 9" || studentClass === "Class 10") {
      if (studentGroup) {
        query.group = { $in: [studentGroup, "All"] };
      }
    } else {
      query.group = { $in: ["General", "All", "N/A"] };
    }

    // Assigned fees for this student
    const assignedFees = await feesCollection.find(query).toArray();
    const studentPayments = await paymentsCollection.find({ studentEmail: userEmail }).toArray();

    let totalFees = 0;
    let totalPaid = 0;
    const categoryMap = {};

    // Calculate Total Assigned Fees & Category Breakdown
    assignedFees.forEach(fee => {
      const amt = Number(fee.amount || 0);
      const cat = fee.category || "General";
      totalFees += amt;

      if (!categoryMap[cat]) {
        categoryMap[cat] = { category: cat, assigned: 0, paid: 0, due: 0 };
      }
      categoryMap[cat].assigned += amt;
    });

    // Calculate Total Paid (Only approved/completed payments)
    studentPayments.forEach(payment => {
      const status = payment.status ? payment.status.toLowerCase() : '';
      const amt = Number(payment.amount || 0);
      const cat = payment.category || "General";

      if (status === 'approved' || status === 'completed' || status === 'paid') {
        totalPaid += amt;
        if (categoryMap[cat]) {
          categoryMap[cat].paid += amt;
        } else {
          categoryMap[cat] = { category: cat, assigned: 0, paid: amt, due: 0 };
        }
      }
    });

    // Calculate Due per category
    Object.keys(categoryMap).forEach(cat => {
      categoryMap[cat].due = Math.max(0, categoryMap[cat].assigned - categoryMap[cat].paid);
    });

    const totalDue = Math.max(0, totalFees - totalPaid);

    return res.status(200).json({
      success: true,
      summary: {
        totalFees,
        totalPaid,
        totalDue,
        categoryBreakdown: Object.values(categoryMap)
      }
    });
  } catch (error) {
    console.error("Student Summary Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});



// ২. Secure Endpoint: POST /api/student/pay

app.post("/api/student/pay", verifyToken, async (req, res) => {
  try {
    const userEmail = req.user?.email;
    const { feeId, feeTitle, amount, trxID } = req.body;

    // ১. Basic Validation
    if (!feeTitle || !amount || !trxID || !feeId) {
      return res.status(400).json({ success: false, message: "All fields are required" });
    }

    // ২. TrxID Length Validation (Exactly 10 characters)
    const cleanedTrxID = trxID.trim().toUpperCase();
    if (cleanedTrxID.length !== 10) {
      return res.status(400).json({ success: false, message: "bKash TrxID must be exactly 10 characters." });
    }

    // ৩. Fetch student details from database
    const student = await usersCollection.findOne({ email: userEmail });

    if (!student || !student.class) {
      return res.status(400).json({ 
        success: false, 
        message: "Complete your academic profile setup first!" 
      });
    }

    // ৪. Duplicate TrxID Check
    const existingTrx = await paymentsCollection.findOne({ trxID: cleanedTrxID });
    if (existingTrx) {
      return res.status(400).json({ success: false, message: "This bKash TrxID has already been used!" });
    }

    // ৫. Duplicate Fee Payment Check 
    const existingFeePayment = await paymentsCollection.findOne({ 
      studentEmail: student.email, 
      feeId: feeId 
    });

    if (existingFeePayment) {
      return res.status(400).json({ 
        success: false, 
        message: `You have already submitted a payment for this fee. Status: ${existingFeePayment.status}` 
      });
    }
    const isHighSchool = student.class === "Class 9" || student.class === "Class 10";
    const finalGroup = isHighSchool ? (student.group || "General") : "General";

    // ৭. Save the payment
    const newPayment = {
      studentEmail: student.email,
      studentName: student.name,
      className: student.class,
      group: finalGroup,
      studentId: student.studentId || "N/A", // Changed from roll to studentId
      feeId, // Storing feeId is important for mapping
      feeTitle,
      amount: Number(amount),
      paymentMethod: 'bKash',
      trxID: cleanedTrxID,
      status: 'pending', // lowercase 'pending' is better for frontend matching
      createdAt: new Date()
    };

    const result = await paymentsCollection.insertOne(newPayment);
     await createNotification({
    recipientRole: "admin",
    title: "New Payment Received",
    message: `Payment of ৳${amount} received from ${student.name} (ID: ${student.studentId || "N/A"}).`,
    type: "payment",
    link: "/dashboard/admin/fees"
  });
    return res.status(201).json({
      success: true,
      message: "Payment submitted successfully!",
      insertedId: result.insertedId
    });
  } catch (error) {
    console.error("Student Pay Error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});

app.get('/api/notice', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit);
    const notices = await noticeCollection
      .find({})
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();

    res.status(200).json(notices);
  } catch (error) {
    console.error("Notice fetch error:", error);
    res.status(500).json({ 
      success: false, 
      message: "নোটিশ লোড করতে সমস্যা হয়েছে", 
      error: error.message 
    });
  }
});


// 🚀 1. FORGOT PASSWORD API

// app.post('/api/auth/forgot-password', async (req, res) => {
//   try {
//     const { email } = req.body;

//     if (!email) {
//       return res.status(400).json({
//         success: false,
//         message: "Email is required",
//       });
//     }

//     const user = await usersCollection.findOne({ email });

//     if (!user) {
//       return res.status(200).json({
//         success: true,
//         message: "If the email exists, an OTP has been sent.",
//       });
//     }

//     // Better Auth reset token generate করবে
//     const auth = await getAuth();
//     await auth.api.requestPasswordReset({
//       body: {
//         email,
//         redirectTo: `${process.env.BETTER_AUTH_URL}/reset-password`,
//       },
//     });

//     res.status(200).json({
//       success: true,
//       message: "An OTP has been sent to your email.",
//     });

//   } catch (error) {
//     console.error("Forgot Password Error:", error);

//     res.status(500).json({
//       success: false,
//       message: "Failed to send OTP email.",
//     });
//   }
// });


// // 🚀 2. RESET PASSWORD API
// app.post('/api/auth/reset-password', async (req, res) => {
//   try {
//     const { email, otp, newPassword } = req.body;

//     if (!email || !otp || !newPassword) {
//       return res.status(400).json({
//         success: false,
//         message: "All fields are required",
//       });
//     }

//     // OTP + expiry check
//     const user = await usersCollection.findOne({
//       email,
//       resetOtp: otp,
//       resetOtpExpires: { $gt: new Date() },
//     });

//     if (!user) {
//       return res.status(400).json({
//         success: false,
//         message: "Invalid or expired OTP!",
//       });
//     }

//     // Better Auth reset token
//     if (!user.resetPasswordToken) {
//       return res.status(400).json({
//         success: false,
//         message: "Password reset token not found or expired.",
//       });
//     }

//     //  Better Auth দিয়ে আসল password reset
//     const auth = await getAuth();
//     await auth.api.resetPassword({
//       body: {
//         newPassword,
//         token: user.resetPasswordToken,
//       },
//     });

//     // OTP + token remove
//     await usersCollection.updateOne(
//       { _id: user._id },
//       {
//         $unset: {
//           resetOtp: "",
//           resetOtpExpires: "",
//           resetPasswordToken: "",
//         },
//         $set: {
//           updatedAt: new Date(),
//         },
//       }
//     );

//     res.status(200).json({
//       success: true,
//       message: "Password reset successful!",
//     });

//   } catch (error) {
//     console.error("Reset Password Error:", error);

//     res.status(500).json({
//       success: false,
//       message: "Failed to reset password.",
//     });
//   }
// });


// ===== paste-2: আগের forgot-password ও reset-password রুট মুছে এই জায়গায় বসান =====

// FORGOT PASSWORD API
app.post("/api/auth/forgot-password", otpRequestLimiter, async (req, res) => {
  try {
    const { email } = req.body || {};

    if (!isText(email, 254)) {
      return res.status(400).json({ success: false, message: "Email is required" });
    }

    const cleanEmail = normalizeEmail(email);

    const emailLimit = await otpRequestEmailLimiter(cleanEmail);
    if (!emailLimit.success) {
      res.set("Retry-After", String(emailLimit.retryAfter));
      return res.status(429).json({
        success: false,
        message: "অনেকবার চেষ্টা হয়েছে, ১৫ মিনিট পরে আবার করুন।",
      });
    }

    // ইমেইল আছে কি নেই, উত্তরে বোঝা যাবে না
    const genericResponse = {
      success: true,
      message: "If the email exists, an OTP has been sent.",
    };

    const user = await usersCollection.findOne({ email: cleanEmail });

    // demo অ্যাকাউন্টের পাসওয়ার্ড রিসেট হবে না
    if (!user || user.isDemo === true) {
      return res.status(200).json(genericResponse);
    }

    const auth = await getAuth();
    await auth.api.requestPasswordReset({
      body: {
        email: cleanEmail,
        redirectTo: `${process.env.BETTER_AUTH_URL}/reset-password`,
      },
    });

    return res.status(200).json(genericResponse);
  } catch (error) {
    console.error("Forgot Password Error:", error.message);
    return res.status(500).json({ success: false, message: "Failed to send OTP email." });
  }
});

// RESET PASSWORD API
app.post("/api/auth/reset-password", otpVerifyLimiter, async (req, res) => {
  try {
    const { email, otp, newPassword } = req.body || {};

    if (!isText(email, 254) || !isText(otp, 6) || !isText(newPassword, 128)) {
      return res.status(400).json({ success: false, message: "All fields are required" });
    }
    if (!/^\d{6}$/.test(otp)) {
      return res.status(400).json({ success: false, message: "Invalid or expired OTP!" });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({
        success: false,
        message: "Password must be at least 8 characters.",
      });
    }

    const cleanEmail = normalizeEmail(email);

    const emailLimit = await otpVerifyEmailLimiter(cleanEmail);
    if (!emailLimit.success) {
      res.set("Retry-After", String(emailLimit.retryAfter));
      return res.status(429).json({
        success: false,
        message: "অনেকবার ভুল চেষ্টা হয়েছে, ১৫ মিনিট পরে আবার করুন।",
      });
    }

    // প্রতিটি চেষ্টা আগে গণনা হয়, ৫ বারের বেশি OTP মেলানো যাবে না
    const user = unwrap(
      await usersCollection.findOneAndUpdate(
        {
          email: cleanEmail,
          resetOtpExpires: { $gt: new Date() },
          $or: [
            { resetOtpAttempts: { $lt: MAX_OTP_ATTEMPTS } },
            { resetOtpAttempts: { $exists: false } },
          ],
        },
        { $inc: { resetOtpAttempts: 1 } },
        { returnDocument: "before" }
      )
    );

    if (!user || user.isDemo === true || !user.resetOtp || !user.resetPasswordToken) {
      return res.status(400).json({ success: false, message: "Invalid or expired OTP!" });
    }

    const expected = Buffer.from(String(user.resetOtp));
    const given = Buffer.from(hashOtp(otp));
    const otpMatches =
      expected.length === given.length && crypto.timingSafeEqual(expected, given);

    if (!otpMatches) {
      return res.status(400).json({ success: false, message: "Invalid or expired OTP!" });
    }

    // Better Auth দিয়ে আসল password reset
    const auth = await getAuth();
    await auth.api.resetPassword({
      body: {
        newPassword,
        token: user.resetPasswordToken,
      },
    });

    // OTP, token ও গণনা মুছে ফেলা
    await usersCollection.updateOne(
      { _id: user._id },
      {
        $unset: {
          resetOtp: "",
          resetOtpExpires: "",
          resetOtpAttempts: "",
          resetPasswordToken: "",
        },
        $set: { updatedAt: new Date() },
      }
    );

    return res.status(200).json({ success: true, message: "Password reset successful!" });
  } catch (error) {
    console.error("Reset Password Error:", error.message);
    return res.status(500).json({ success: false, message: "Failed to reset password." });
  }
});

// Express route for updating student profile
app.put("/api/profile/update-student",verifyToken, async (req, res) => {
  try {
    const userEmail = req.user?.email;

    if (!userEmail) {
      return res.status(401).json({ error: "Unauthorized access" });
    }

    const usersCollection = db.collection("user");
    const currentUser = await usersCollection.findOne({ email: userEmail });

    if (!currentUser) {
      return res.status(404).json({ error: "User not found" });
    }

    if (currentUser.role !== "student") {
      return res.status(403).json({ error: "Only students can update this info" });
    }
    if (currentUser.class || currentUser.phone) {
      return res.status(400).json({ 
        error: "Your academic info is locked. Contact Admin to make changes." 
      });
    }

    const { studentClass, studentGroup, studentPhone } = req.body;

    if (!studentClass || !studentPhone) {
      return res.status(400).json({ error: "Class and Phone are required." });
    }

    let finalGroup = studentGroup;
    if (["Class 6", "Class 7", "Class 8"].includes(studentClass)) {
      finalGroup = "General";
    }

    const result = await usersCollection.updateOne(
      { email: userEmail },
      {
        $set: {
          class: studentClass,
          group: finalGroup,
          phone: studentPhone,
          updatedAt: new Date()
        },
      }
    );

    if (result.modifiedCount === 0) {
      return res.status(400).json({ error: "Failed to update profile." });
    }

    const updatedUser = await usersCollection.findOne({ email: userEmail });

    return res.status(200).json({
      success: true,
      message: "Academic info saved and locked successfully!",
      user: updatedUser,
    });

  } catch (error) {
    console.error("Update Error:", error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
});


app.get("/api/profile/me",verifyToken, async (req, res) => {
  try {
    const userEmail = req.user?.email; // Auth Middleware থেকে প্রাপ্ত ইমেইল

    if (!userEmail) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const usersCollection = db.collection("user");
    const dbUser = await usersCollection.findOne({ email: userEmail });

    return res.status(200).json({ success: true, user: dbUser });
  } catch (error) {
    return res.status(500).json({ error: "Internal Server Error" });
  }
});

// 1. Submit Application Route
app.post('/api/admission/apply',verifyToken, async (req, res) => {
  try {
    const {
      applicantName, dateOfBirth, gender, email, phone, profilePhoto,
      previousSchool, applyingClass, group, previousClass, previousResult,
      fatherName, motherName, guardianPhone, guardianEmail, address
    } = req.body;

    if (!applicantName || !email || !phone || !applyingClass || !fatherName || !guardianPhone) {
      return res.status(400).json({ success: false, message: 'Please fill in all required fields.' });
    }
    const currentUser = await usersCollection.findOne({ email: email });

    if (!currentUser) {
      return res.status(404).json({ success: false, message: 'User account not found. Please register first.' });
    }

    // ১. Admin ও Teacher চেক
    if (currentUser.role === 'admin' || currentUser.role === 'teacher') {
      return res.status(403).json({ success: false, message: 'Admins and Teachers are not allowed to apply.' });
    }
    if (currentUser.studentId) {
      return res.status(400).json({ 
        success: false, 
        message: `You are already an active student with Student ID: ${currentUser.studentId}. Application not allowed.` 
      });
    }

    const existingApp = await admissionCollection.findOne({
      $or: [{ email: email }, { phone: phone }]
    });

    if (existingApp) {
      return res.status(400).json({
        success: false,
        message: 'An application with this email or phone number already exists.'
      });
    }

    // Group Logic Fix
    let selectedGroup = 'General';
    if (['Class 9', 'Class 10'].includes(applyingClass)) {
      if (!group || group === 'General') {
        return res.status(400).json({ success: false, message: 'Please select Science, Arts, or Commerce for Class 9/10.' });
      }
      selectedGroup = group;
    }

    const applicationId = await generateApplicationId();

    const newDoc = {
      applicationId,
      applicantName,
      dateOfBirth,
      gender,
      email,
      phone,
      profilePhoto: profilePhoto || '',
      previousSchool,
      applyingClass,
      group: selectedGroup,
      previousClass,
      previousResult,
      fatherName,
      motherName,
      guardianPhone,
      guardianEmail: guardianEmail || '',
      address,
      status: 'Pending',
      submittedAt: new Date(),
      reviewedAt: null,
      reviewedBy: null,
      rejectionReason: ''
    };

    const result = await admissionCollection.insertOne(newDoc);
     await createNotification({
    recipientRole: "admin",
    title: "New Admission Application",
    message: `New admission form submitted by ${applicantName} for ${applyingClass}.`,
    type: "admission",
    link: "/dashboard/admin/admissions"
  });

    res.status(201).json({
      success: true,
      message: 'Application Submitted Successfully',
      data: {
        _id: result.insertedId,
        applicationId,
        applicantName,
        applyingClass,
        group: selectedGroup,
        status: 'Pending'
      }
    });

  } catch (error) {
    console.error('Admission Submit Error:', error);
    res.status(500).json({ success: false, message: 'Server error while submitting application.', error: error.message });
  }
});


app.get('/api/admission/my-status', verifyToken, async (req, res) => {
  try {
    const { email } = req.query;

    if (!email) {
      return res.status(400).json({ success: false, message: 'Email query parameter is required.' });
    }

    const application = await admissionCollection.findOne({ email });

    if (!application) {
      return res.json({ success: true, data: null }); 
    }

    res.json({
      success: true,
      data: {
        applicationId: application.applicationId,
        applicantName: application.applicantName,
        applyingClass: application.applyingClass,
        group: application.group,
        status: application.status,
        adminRemarks: application.rejectionReason || ''
      }
    });

  } catch (error) {
    console.error('Status Check Error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch application status.' });
  }
});

//  * 2. Admin Route: Dynamic Stats
//  * GET /api/admin/stats
 
app.get('/api/admin/stats/count', verifyToken, async (req, res) => {
  try {
    const total = await admissionCollection.countDocuments();
    const pending = await admissionCollection.countDocuments({ status: 'Pending' });
    const approved = await admissionCollection.countDocuments({ status: 'Approved' });
    const rejected = await admissionCollection.countDocuments({ status: 'Rejected' });

    res.json({
      success: true,
      stats: { total, pending, approved, rejected }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch statistics.' });
  }
});

/**
 * 3. Admin Route: Search, Filter & Pagination
 * GET /api/admin/applications
 */
app.get('/api/admin/applications',verifyToken, async (req, res) => {
  try {
    const { search, applyingClass, group, status, page = 1, limit = 10 } = req.query;

    let query = {};

    if (search) {
      query.$or = [
        { applicantName: { $regex: search,$options: 'i' } },
        { applicationId: { $regex: search,$options: 'i' } },
        { email: { $regex: search,$options: 'i' } }
      ];
    }

    if (applyingClass) query.applyingClass = applyingClass;
    if (group) query.group = group;
    if (status) query.status = status;

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const applications = await admissionCollection
      .find(query)
      .sort({ submittedAt: -1 })
      .skip(skip)
      .limit(parseInt(limit))
      .toArray();

    const totalApplications = await admissionCollection.countDocuments(query);

    res.json({
      success: true,
      data: applications,
      pagination: {
        total: totalApplications,
        page: parseInt(page),
        limit: parseInt(limit),
        totalPages: Math.ceil(totalApplications / parseInt(limit))
      }
    });

  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch applications.' });
  }
});

/**
 * 4. Admin Route: Approve Application
 * PATCH /api/admin/approve/:id
 */
app.patch('/api/admin/approve/:id', verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const adminIdentifier = req.user?.email || 'Admin';

    const result = await admissionCollection.findOneAndUpdate(
      { _id: new ObjectId(id) },
      {
        $set: {
          status: 'Approved',
          reviewedAt: new Date(),
          reviewedBy: adminIdentifier,
          rejectionReason: ''
        }
      },
      { returnDocument: 'after' }
    );

    if (!result) {
      return res.status(404).json({ success: false, message: 'Application not found.' });
    }

    res.json({
      success: true,
      message: 'Application approved successfully.',
      data: result
    });

  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to approve application.' });
  }
});

/**
 * 5. Admin Route: Reject Application
 * PATCH /api/admin/reject/:id
 */
app.patch('/api/admin/reject/:id', verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { rejectionReason } = req.body;
    const adminIdentifier = req.user?.email || 'Admin';

    if (!rejectionReason) {
      return res.status(400).json({ success: false, message: 'Rejection reason is required.' });
    }

    const result = await admissionCollection.findOneAndUpdate(
      { _id: new ObjectId(id) },
      {
        $set: {
          status: 'Rejected',
          rejectionReason,
          reviewedAt: new Date(),
          reviewedBy: adminIdentifier
        }
      },
      { returnDocument: 'after' }
    );

    if (!result) {
      return res.status(404).json({ success: false, message: 'Application not found.' });
    }

    res.json({
      success: true,
      message: 'Application rejected.',
      data: result
    });

  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to reject application.' });
  }
});

app.get("/api/notifications", verifyToken, async (req, res) => {
  try {
    const { email, role, studentClass } = req.query;

    if (!email || !role) {
      return res.status(400).json({
        success: false,
        message: "Email and role are required"
      });
    }

    let query;

    if (role === "admin") {
      query = {
        $or: [
          { recipientRole: "admin", recipientEmail: email },
          { recipientRole: "admin", recipientEmail: null },
          { recipientRole: "all" }
        ]
      };
    } else if (role === "teacher") {
      query = {
        $or: [
          { recipientRole: "teacher", recipientEmail: email },
          { recipientRole: "teacher", recipientEmail: null },
          { recipientRole: "all" }
        ]
      };
    } else if (role === "student") {
      const studentConditions = [
        { recipientRole: "student", recipientEmail: email },
        { recipientRole: "all" }
      ];

      
      if (studentClass && studentClass !== "undefined" && studentClass !== "null") {
        studentConditions.push({
          recipientRole: "student",
          targetClass: { $regex: new RegExp(`^${studentClass.trim()}$`, "i") } 
        });
      }

      query = { $or: studentConditions };
    } else {
      query = { recipientRole: role };
    }

    const notifications = await notificationsCollection
      .find(query)
      .sort({ createdAt: -1 })
      .limit(20)
      .toArray();

    return res.json({
      success: true,
      notifications
    });

  } catch (error) {
    console.error("Notification fetch error:", error);
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

app.patch("/api/notifications/:id/read",verifyToken, async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid Notification ID" });
    }

    const result = await db.collection("notifications").updateOne(
      { _id: new ObjectId(id) },
      { $set: { isRead: true } }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({ success: false, message: "Notification not found" });
    }

    res.json({ success: true, message: "Notification marked as read" });
  } catch (error) {
    console.error("Error updating notification:", error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// ২. নোটিফিকেশন ডিলিট করার API (DELETE)
app.delete("/api/notifications/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid Notification ID" });
    }

    const result = await db.collection("notifications").deleteOne({
      _id: new ObjectId(id),
    });

    if (result.deletedCount === 0) {
      return res.status(404).json({ success: false, message: "Notification not found" });
    }

    res.json({ success: true, message: "Notification deleted successfully" });
  } catch (error) {
    console.error("Error deleting notification:", error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// accadimic result public page e 

app.get('/api/results', async (req, res) => {
  try {
    const { classId, examType, roll, group } = req.query;

    if (!classId || !examType || !roll) {
      return res.status(400).json({
        success: false,
        message: "Class, Exam Type and Roll/Student ID are required"
      });
    }

    const cleanRoll = roll.trim();
    const rollRegex = new RegExp(`^${cleanRoll}$`, "i");
    const examRegex = new RegExp(`^${examType.trim()}$`, "i");
    const targetClass = classId.trim();
    const targetGroup = group ? group.trim() : "General";

    // ১. routineCollection থেকে ওই ক্লাস ও গ্রুপের মোট ইউনিক সাবজেক্ট সংখ্যা বের করা
    const routineSubjects = await routineCollection.distinct("subjectName", { 
      classId: targetClass,
      $or: [
        { group: targetGroup }, 
        { group: "General" }, 
        { group: { $exists: false } }
      ]
    });

    const totalClassSubjectsCount = routineSubjects.length;

    // ২. স্টুডেন্টের সব পাবলিশড মার্কস রেকর্ড খোঁজা
    const publishedMarks = await marksCollection.find({
      classId: targetClass,
      examType: { $regex: examRegex },
      status: "Published",
      $or: [
        { roll: { $regex: rollRegex } },
        { studentId: { $regex: rollRegex } }
      ]
    }).toArray();

    if (publishedMarks.length === 0) {
      return res.status(404).json({
        success: false,
        message: "No published result found for the provided student roll/ID."
      });
    }

    // ৩. রুটিনের মোট সাবজেক্টের সাথে পাবলিশড সাবজেক্টের সংখ্যা মেলানো
    if (totalClassSubjectsCount > 0 && publishedMarks.length < totalClassSubjectsCount) {
      return res.status(403).json({
        success: false,
        message: `Term result is incomplete! (${publishedMarks.length}/${totalClassSubjectsCount} subjects published). Full marksheet will be available once all subjects are published by Admin.`
      });
    }

    // ৪. সব সাবজেক্টের রেজাল্ট পাবলিশড থাকলে রেসপন্স পাঠানো
    const studentInfo = publishedMarks[0];
    const totalObtainedMarks = publishedMarks.reduce((sum, item) => sum + (Number(item.obtainedMarks) || 0), 0);

    const formattedResult = {
      studentName: studentInfo.studentName,
      roll: studentInfo.roll,
      classId: studentInfo.classId,
      group: studentInfo.group || "General",
      examType: studentInfo.examType,
      totalMarks: totalObtainedMarks,
      subjects: publishedMarks.map(item => ({
        subjectName: item.subjectName,
        obtainedMarks: item.obtainedMarks,
        teacherName: item.teacherName
      }))
    };

    res.status(200).json({
      success: true,
      data: formattedResult
    });

  } catch (error) {
    console.error("Result fetch error:", error);
    res.status(500).json({ success: false, message: "Failed to fetch result" });
  }
});



// ডিজিটাল লাইব্রেরি jonno use kortesi 

// ১. নতুন ক্যাটেগরি তৈরি করা (Duplicate Name & Slug Prevention সহ)
app.post('/api/library/categories', verifyToken, async (req, res) => {
  try {
    const { name, slug, description, isActive } = req.body;

    if (!name) {
      return res.status(400).json({ success: false, message: "Category name is required." });
    }

    const trimmedName = name.trim();
    const formattedSlug = (slug ? slug.trim() : trimmedName)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)+/g, '');

    // ডুপ্লিকেট চেক
    const existing = await libraryCategoryCollection.findOne({
      $or: [{ name: new RegExp(`^${trimmedName}$`, "i") }, { slug: formattedSlug }]
    });

    if (existing) {
      return res.status(400).json({ success: false, message: "Category name or slug already exists." });
    }

    const newCategory = {
      name: trimmedName,
      slug: formattedSlug,
      description: description ? description.trim() : "",
      isActive: isActive !== undefined ? isActive : true,
      createdAt: new Date(),
      updatedAt: new Date()
    };

    const result = await libraryCategoryCollection.insertOne(newCategory);
    res.status(201).json({ success: true, message: "Category created successfully", categoryId: result.insertedId });
  } catch (error) {
    console.error("Error creating category:", error); // টার্মিনালে এই লগটি চেক করুন
    res.status(500).json({ success: false, message: "Failed to create category", error: error.message });
  }
});

// ২. সব ক্যাটেগরি ফেচ করা (Search অপশন সহ)
app.get('/api/library/categories', async (req, res) => {
  try {
    const { search } = req.query;
    const query = {};

    if (search) {
      query.name = { $regex: search.trim(), $options: "i" };
    }

    const categories = await libraryCategoryCollection.find(query).sort({ createdAt: -1 }).toArray();
    res.status(200).json({ success: true, categories });
  } catch (error) {
    console.error("Error fetching categories:", error);
    res.status(500).json({ success: false, message: "Failed to fetch categories" });
  }
});

// ৩. ক্যাটেগরি আপডেট করা
app.patch('/api/library/categories/:id', verifyToken, async (req, res) => {
  try {
    const categoryId = req.params.id;
    const { name, slug, description, isActive } = req.body; // slug এখানে রিসিভ করা হলো

    const updateData = { updatedAt: new Date() };
    if (isActive !== undefined) updateData.isActive = isActive;
    if (description !== undefined) updateData.description = description.trim();

    // যদি নাম বা স্লাগ পাঠানো হয়
    if (name || slug) {
      const trimmedName = name ? name.trim() : "";
      
      // যদি ইউজার স্লাগ পাঠায় সেটি ব্যবহার হবে, না হলে নাম থেকে জেনারেট হবে
      const formattedSlug = (slug ? slug.trim() : trimmedName)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)+/g, '');

      // অন্য কোনো ক্যাটেগরির সাথে নাম বা স্লাগের ডুপ্লিকেট চেক
      const queryFilter = {
        _id: { $ne: new ObjectId(categoryId) },
        $or: []
      };

      if (trimmedName) {
        queryFilter.$or.push({ name: new RegExp(`^${trimmedName}$`, "i") });
      }
      if (formattedSlug) {
        queryFilter.$or.push({ slug: formattedSlug });
      }

      const existing = await libraryCategoryCollection.findOne(queryFilter);

      if (existing) {
        return res.status(400).json({ success: false, message: "Category name or slug already exists." });
      }

      if (trimmedName) updateData.name = trimmedName;
      if (formattedSlug) updateData.slug = formattedSlug;
    }

    const result = await libraryCategoryCollection.updateOne(
      { _id: new ObjectId(categoryId) },
      { $set: updateData }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({ success: false, message: "Category not found." });
    }

    res.status(200).json({ success: true, message: "Category updated successfully" });
  } catch (error) {
    console.error("Error updating category:", error);
    res.status(500).json({ success: false, message: "Failed to update category", error: error.message });
  }
});

// ৪. ক্যাটেগরি স্ট্যাটাস (Active/Inactive) টগল করা
app.patch('/api/library/categories/status/:id', verifyToken, async (req, res) => {
  try {
    const categoryId = req.params.id;
    const category = await libraryCategoryCollection.findOne({ _id: new ObjectId(categoryId) });

    if (!category) {
      return res.status(404).json({ success: false, message: "Category not found." });
    }

    const newStatus = !category.isActive;
    await libraryCategoryCollection.updateOne(
      { _id: new ObjectId(categoryId) },
      { $set: { isActive: newStatus, updatedAt: new Date() } }
    );

    res.status(200).json({ success: true, message: `Category status updated to ${newStatus ? 'Active' : 'Inactive'}` });
  } catch (error) {
    console.error("Error toggling category status:", error);
    res.status(500).json({ success: false, message: "Failed to update category status" });
  }
});

// ৫. ক্যাটেগরি ডিলিট করা (বই থাকলে ডিলিট করতে না দেওয়া)
app.delete('/api/library/categories/:id', verifyToken, async (req, res) => {
  try {
    const categoryId = req.params.id;

    // চেক করা এই ক্যাটেগরির অধীনে কোনো বই আছে কি না
    const booksCount = await libraryCollection.countDocuments({ categoryId: new ObjectId(categoryId) });
    if (booksCount > 0) {
      return res.status(400).json({ 
        success: false, 
        message: `Cannot delete! There are ${booksCount} books associated with this category.` 
      });
    }

    const result = await libraryCategoryCollection.deleteOne({ _id: new ObjectId(categoryId) });
    if (result.deletedCount === 0) {
      return res.status(404).json({ success: false, message: "Category not found." });
    }

    res.status(200).json({ success: true, message: "Category deleted successfully" });
  } catch (error) {
    console.error("Error deleting category:", error);
    res.status(500).json({ success: false, message: "Failed to delete category" });
  }
});


// ১. নতুন বই তৈরি করা (POST)
app.post('/api/library/books', verifyToken, async (req, res) => {
  try {
    const { title, author, categoryId, className, subject, coverImage, pdfUrl, description, isActive } = req.body;

    if (!title || !author || !categoryId || !className || !subject || !pdfUrl) {
      return res.status(400).json({ success: false, message: "Required fields (Title, Author, Category, Class, Subject, PDF) are missing." });
    }

    const newBook = {
      title: title.trim(),
      author: author.trim(),
      categoryId: new ObjectId(categoryId),
      className: className.trim(),
      subject: subject.trim(),
      coverImage: coverImage ? coverImage.trim() : "",
      pdfUrl: pdfUrl.trim(),
      description: description ? description.trim() : "",
      isActive: isActive !== undefined ? isActive : true,
      createdAt: new Date(),
      updatedAt: new Date()
    };

    const result = await libraryCollection.insertOne(newBook);
    res.status(201).json({ success: true, message: "Book added successfully!", bookId: result.insertedId });
  } catch (error) {
    console.error("Error creating book:", error);
    res.status(500).json({ success: false, message: "Failed to add book", error: error.message });
  }
});

// ২. সব বই ফেচ করা (Search, Category, Class, Subject ফিল্টার ও Pagination সহ) (GET)
app.get('/api/library/books', async (req, res) => {
  try {
    const { search, categoryId, className, subject, page = 1, limit = 10 } = req.query;
    const query = {};

    if (search) {
      query.$or = [
        { title: { $regex: search.trim(), $options: "i" } },
        { author: { $regex: search.trim(), $options: "i" } }
      ];
    }

    if (categoryId) {
      query.categoryId = new ObjectId(categoryId);
    }

    if (className) {
      query.className = className.trim();
    }

    if (subject) {
      query.subject = { $regex: subject.trim(), $options: "i" };
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);

    // Aggregation পাইপলাইন ব্যবহার করে ক্যাটেগরি ডিটেলস যুক্ত করা (Lookup)
    const pipeline = [
      { $match: query },
      {
        $lookup: {
          from: "libraryCategoryCollection",
          localField: "categoryId",
          foreignField: "_id",
          as: "categoryDetails"
        }
      },
      { $unwind: { path: "$categoryDetails", preserveNullAndEmptyArrays: true } },
      { $sort: { createdAt: -1 } },
      { $skip: skip },
      { $limit: parseInt(limit) }
    ];

    const books = await libraryCollection.aggregate(pipeline).toArray();
    const totalBooks = await libraryCollection.countDocuments(query);

    res.status(200).json({
      success: true,
      books,
      totalBooks,
      totalPages: Math.ceil(totalBooks / parseInt(limit)),
      currentPage: parseInt(page)
    });
  } catch (error) {
    console.error("Error fetching books:", error);
    res.status(500).json({ success: false, message: "Failed to fetch books", error: error.message });
  }
});

// ৩. নির্দিষ্ট একটি বইয়ের তথ্য আনা (GET by ID)
app.get('/api/library/books/:id', async (req, res) => {
  try {
    const bookId = req.params.id;
    const book = await libraryCollection.findOne({ _id: new ObjectId(bookId) });

    if (!book) {
      return res.status(404).json({ success: false, message: "Book not found." });
    }

    res.status(200).json({ success: true, book });
  } catch (error) {
    console.error("Error fetching single book:", error);
    res.status(500).json({ success: false, message: "Failed to fetch book details", error: error.message });
  }
});

// ৪. বই আপডেট করা (PATCH)
app.patch('/api/library/books/:id', verifyToken, async (req, res) => {
  try {
    const bookId = req.params.id;
    const { title, author, categoryId, className, subject, coverImage, pdfUrl, description, isActive } = req.body;

    const updateData = { updatedAt: new Date() };
    if (title) updateData.title = title.trim();
    if (author) updateData.author = author.trim();
    if (categoryId) updateData.categoryId = new ObjectId(categoryId);
    if (className) updateData.className = className.trim();
    if (subject) updateData.subject = subject.trim();
    if (coverImage !== undefined) updateData.coverImage = coverImage.trim();
    if (pdfUrl) updateData.pdfUrl = pdfUrl.trim();
    if (description !== undefined) updateData.description = description.trim();
    if (isActive !== undefined) updateData.isActive = isActive;

    const result = await libraryCollection.updateOne(
      { _id: new ObjectId(bookId) },
      { $set: updateData }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({ success: false, message: "Book not found." });
    }

    res.status(200).json({ success: true, message: "Book updated successfully!" });
  } catch (error) {
    console.error("Error updating book:", error);
    res.status(500).json({ success: false, message: "Failed to update book", error: error.message });
  }
});

// ৫. বই ডিলিট করা (DELETE)
app.delete('/api/library/books/:id', verifyToken, async (req, res) => {
  try {
    const bookId = req.params.id;
    const result = await libraryCollection.deleteOne({ _id: new ObjectId(bookId) });

    if (result.deletedCount === 0) {
      return res.status(404).json({ success: false, message: "Book not found." });
    }

    res.status(200).json({ success: true, message: "Book deleted successfully!" });
  } catch (error) {
    console.error("Error deleting book:", error);
    res.status(500).json({ success: false, message: "Failed to delete book", error: error.message });
  }
});

// admin celender colletion 
app.get("/api/calendar", async (req, res) => {
  try {
    const { year } = req.query;
    const query = typeof year === "string" ? { academicYear: year } : {};
    const events = await calendarCollection.find(query).sort({ startDate: 1 }).toArray();
    res.send({ success: true, events });
  } catch (error) {
    console.error("Calendar GET error:", error);
    res.status(500).send({ success: false, message: "Failed to load calendar." });
  }
});

// ===== 4. POST (Admin) =====
app.post("/api/admin/calendar", verifyToken, async (req, res) => {
  try {
    const { data, error } = validateCalendarEvent(req.body);
    if (error) return res.status(400).send({ success: false, message: error });

    const result = await calendarCollection.insertOne({ ...data, createdAt: new Date() });
    res.status(201).send({ success: true, insertedId: result.insertedId });
  } catch (error) {
    console.error("Calendar POST error:", error);
    res.status(500).send({ success: false, message: "Failed to create event." });
  }
});

// ===== 5. PATCH (Admin) - ফ্রন্টএন্ড থেকে পুরো ফর্মের ডাটা পাঠাতে হবে =====
app.patch("/api/admin/calendar/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ success: false, message: "Invalid event ID." });
    }

    const { data, error } = validateCalendarEvent(req.body);
    if (error) return res.status(400).send({ success: false, message: error });

    const result = await calendarCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: { ...data, updatedAt: new Date() } }
    );

    if (result.matchedCount === 0) {
      return res.status(404).send({ success: false, message: "Event not found." });
    }
    res.send({ success: true, message: "Event updated." });
  } catch (error) {
    console.error("Calendar PATCH error:", error);
    res.status(500).send({ success: false, message: "Failed to update event." });
  }
});

// ===== 6. DELETE (Admin) =====
app.delete("/api/admin/calendar/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ success: false, message: "Invalid event ID." });
    }

    const result = await calendarCollection.deleteOne({ _id: new ObjectId(id) });
    if (result.deletedCount === 0) {
      return res.status(404).send({ success: false, message: "Event not found." });
    }
    res.send({ success: true, message: "Event deleted." });
  } catch (error) {
    console.error("Calendar DELETE error:", error);
    res.status(500).send({ success: false, message: "Failed to delete event." });
  }
});



    // Send a ping to confirm a successful connection
    // await client.db("admin").command({ ping: 1 });
    console.log("Pinged your deployment. You successfully connected to MongoDB!");
  } finally {
    // Ensures that the client will close when you finish/error
    // await client.close();
  }
}
run().catch(console.dir);

// app.listen(PORT, () => {
//   console.log(`🚀 EduManage server running on port ${PORT}`);
// });

// module.exports = app;

if (process.env.NODE_ENV !== "production") {
  app.listen(PORT, () => {
    console.log(`🚀 EduManage server running on port ${PORT}`);
  });
}

module.exports = app;