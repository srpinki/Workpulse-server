const dotenv = require("dotenv");
const express = require("express");
const cors = require("cors");
const app = express();
const port = process.env.PORT || 3000;
const { MongoClient, ServerApiVersion } = require("mongodb");
const admin = require("firebase-admin");
const { ObjectId } = require("mongodb");
dotenv.config();

const stripe = require("stripe")(process.env.PAYMENT_GATEWAY_KEY);

//middleware
app.use(cors());
app.use(express.json());

const decodedKey = Buffer.from(process.env.FIREBASE_SERVICE_KEY, 'base64').toString('utf8');
const serviceAccount = JSON.parse(decodedKey);
//const serviceAccount = require("./firebase-admin-key.json");

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.sanctt6.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

async function run() {
  try {
    // Connect the client to the server	(optional starting in v4.7)
    // await client.connect();

    const db = client.db("workPulseDb"); //database name
    const usersCollection = db.collection("users");
    const worksheetCollection = db.collection("employee_worksheets");
    const payrollCollection = db.collection("payroll");
    const contactCollection = db.collection("contact_messages");

    //custom middlewears
    const verifyFbToken = async (req, res, next) => {
      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith("Bearer ")) {
        return res.status(401).send({ message: "Unauthorized access" });
      }

      const token = authHeader.split(" ")[1];

      try {
        const decoded = await admin.auth().verifyIdToken(token);
        req.decoded = decoded;
        next();
      } catch (error) {
        console.error("Token verification failed:", error);
        res.status(403).send({ message: "Forbidden access" });
      }
    };

    app.post("/users", async (req, res) => {
      const email = req.body.email;
      const userExists = await usersCollection.findOne({ email });
      if (userExists) {
        return res
          .status(200)
          .send({ message: "user already exists", inserted: false });
      }
      const user = req.body;
      const result = await usersCollection.insertOne(user);
      res.send(result);
    });

    // GET user role by email
    app.get("/users/role/:email", verifyFbToken, async (req, res) => {
      const email = req.params.email;
      const user = await usersCollection.findOne({ email });
      res.send({ role: user?.role || "Employee" });
    });

    //add new worksheet for emplyoee
    app.post("/worksheet", verifyFbToken, async (req, res) => {
      const data = req.body;
      const userEmail = req.decoded.email;

      const newWork = {
        ...data,
        email: userEmail,
        createdAt: new Date(),
      };

      const result = await worksheetCollection.insertOne(newWork);
      res.send(result);
    });

    //get worksheet
    app.get("/worksheet", verifyFbToken, async (req, res) => {
      const userEmail = req.decoded.email;
      const result = await worksheetCollection
        .find({ email: userEmail })
        .sort({ date: -1 }) // show latest first
        .toArray();
      res.send(result);
    });

    //update worksheet

    app.put("/worksheet/:id", verifyFbToken, async (req, res) => {
      const { id } = req.params;
      const updates = req.body;
      const userEmail = req.decoded.email;

      const result = await worksheetCollection.updateOne(
        { _id: new ObjectId(id), email: userEmail },
        { $set: updates }
      );

      res.send(result);
    });

    //delete worksheet
    app.delete("/worksheet/:id", verifyFbToken, async (req, res) => {
      const { id } = req.params;
      const userEmail = req.decoded.email;

      const result = await worksheetCollection.deleteOne({
        _id: new ObjectId(id),
        email: userEmail,
      });

      res.send(result);
    });

    // GET /payment-history - Only for logged-in employees
    app.get("/payment-history", verifyFbToken, async (req, res) => {
      try {
        const email = req.decoded.email;
        const page = parseInt(req.query.page) || 1;
        const limit = 5;
        const skip = (page - 1) * limit;

        // Filter only paid records
        const payments = await payrollCollection
          .find({ email, paymentDate: { $exists: true } }) // only show paid ones
          .sort({ paymentDate: -1 }) // newest first
          .skip(skip)
          .limit(limit)
          .toArray();

        res.send(payments);
      } catch (error) {
        console.error(" Error in /payment-history:", error);
        res.status(500).send({ error: "Internal server error." });
      }
    });

    //get emplyoees only for hr role
    app.get("/employees", verifyFbToken, async (req, res) => {
      try {
        const email = req.decoded.email;
        const hr = await usersCollection.findOne({ email });

        // Make sure only HRs can access this
        if (!hr || hr.role !== "HR") {
          return res.status(403).send({ message: "Forbidden: HR only" });
        }

        // Fetch only users with role 'employee'
        const employees = await usersCollection
          .find({ role: "Employee" })
          .toArray();

        res.send(employees);
      } catch (error) {
        console.error("Error fetching employees:", error);
        res.status(500).send({ message: "Internal server error" });
      }
    });

    app.patch("/employee/verify/:id", verifyFbToken, async (req, res) => {
      const id = req.params.id;
      const user = await usersCollection.findOne({ _id: new ObjectId(id) });
      const currentStatus = user?.isVerified || false;

      const result = await usersCollection.updateOne(
        { _id: new ObjectId(id) },
        { $set: { isVerified: !currentStatus } }
      );

      res.send(result);
    });

    app.post("/payroll", verifyFbToken, async (req, res) => {
      const { employeeId, name, email, salary, month, year } = req.body;

      const result = await payrollCollection.insertOne({
        employeeId,
        name,
        email,
        salary,
        month,
        year,
        status: "pending", // Admin will approve
        createdAt: new Date(),
      });

      res.send(result);
    });

    // fetch employee by ID
    app.get("/employees/:id", async (req, res) => {
      const { id } = req.params;
      const employee = await usersCollection.findOne({ _id: new ObjectId(id) });
      res.send(employee);
    });

    // backend route for getting indivisual employeeId
    app.get("/payments/:id", verifyFbToken, async (req, res) => {
      const { id } = req.params;

      try {
        const payments = await payrollCollection
          .find({ employeeId: id }) // ✅ match string with string
          .toArray();

        res.send(payments);
      } catch (err) {
        console.error("Error fetching payments:", err);
        res.status(500).send({ error: "Failed to fetch payments." });
      }
    });

    //Fetch All Verified Users
    app.get("/users/verified", async (req, res) => {
      const users = await usersCollection
        .find({ isVerified: true, role: { $ne: "Admin" } })
        .toArray();
      res.send(users);
    });

    //Fire a User
    app.patch("/users/fire/:id", async (req, res) => {
      const { id } = req.params;
      const result = await usersCollection.updateOne(
        { _id: new ObjectId(id) },
        { $set: { status: "fired" } }
      );
      res.send(result);
    });

    //promote to HR
    app.patch("/users/make-hr/:id", async (req, res) => {
      const { id } = req.params;
      const result = await usersCollection.updateOne(
        { _id: new ObjectId(id) },
        { $set: { role: "HR" } }
      );
      res.send(result);
    });

    //update salary
    app.patch("/users/update-salary/:id", async (req, res) => {
      const { id } = req.params;
      const { salary } = req.body;
      const result = await usersCollection.updateOne(
        { _id: new ObjectId(id) },
        { $set: { salary: salary } }
      );
      res.send(result);
    });

    //create payment intant
    app.post("/create-payment-intent", async (req, res) => {
      const { amount } = req.body;

      const paymentIntent = await stripe.paymentIntents.create({
        amount: amount * 100, // convert to cents
        currency: "usd",
        payment_method_types: ["card"],
      });

      res.send({ clientSecret: paymentIntent.client_secret });
    });

    //get payroll
    app.get("/payroll-requests", async (req, res) => {
      try {
        const requests = await payrollCollection
          .find({})
          .sort({ year: -1, month: -1 })
          .toArray();
        res.send(requests);
      } catch (err) {
        res.status(500).send({ error: "Failed to fetch payrolls" });
      }
    });

    // PATCH /mark-paid/:id
    app.patch("/mark-paid/:id", async (req, res) => {
      const id = req.params.id;
      const { paymentDate, transactionId } = req.body;

      try {
        const result = await payrollCollection.updateOne(
          { _id: new ObjectId(id) },
          {
            $set: {
              paymentDate: new Date(paymentDate),
              transactionId,
              status: "paid",
            },
          }
        );

        if (result.modifiedCount > 0) {
          res.send({ success: true });
        } else {
          res
            .status(404)
            .send({ error: "Payroll entry not found or already paid." });
        }
      } catch (error) {
        console.error("Error updating payroll status:", error);
        res.status(500).send({ error: "Failed to update payment status." });
      }
    });

    // GET /work-entries

    app.get("/work-entries", async (req, res) => {
      const { email, month } = req.query;

      const matchStage = {};
      if (email) matchStage.email = email;

      // Fetch from employee_worksheets and join users and payroll collections
      const entries = await worksheetCollection
        .aggregate([
          { $match: matchStage },
          {
            $lookup: {
              from: "users",
              localField: "email",
              foreignField: "email",
              as: "userInfo",
            },
          },
          {
            $lookup: {
              from: "payroll",
              localField: "email",
              foreignField: "email",
              as: "payrollInfo",
            },
          },
          {
            $unwind: {
              path: "$userInfo",
              preserveNullAndEmptyArrays: true,
            },
          },
          {
            $unwind: {
              path: "$payrollInfo",
              preserveNullAndEmptyArrays: true,
            },
          },
          {
            $addFields: {
              name: "$userInfo.name",
              salary: "$userInfo.salary",
              month: "$payrollInfo.month",
              year: "$payrollInfo.year",
            },
          },
          // Optional filter by month after adding it
          ...(month ? [{ $match: { month: month } }] : []),
        ])
        .toArray();

      res.send(entries);
    });

    //dashboard overview
    app.get("/dashboard-overview", async (req, res) => {
      try {
        const totalEmployees = await usersCollection.countDocuments();

        const worksheets = await worksheetCollection.find().toArray();
        const totalEntries = worksheets.length;

        const productivity =
          totalEntries > 0
            ? ((totalEntries / totalEmployees) * 10).toFixed(1)
            : 0;

        res.send({
          totalEmployees,
          productivity,
        });
      } catch (error) {
        console.error("Dashboard Overview Error:", error);
        res.status(500).send({ message: "Failed to load dashboard stats." });
      }
    });

    // POST /api/contact-message
    app.post("/contact-message", async (req, res) => {
      const { email, message } = req.body;

      if (!email || !message) {
        return res
          .status(400)
          .json({ error: "Email and message are required" });
      }

      try {
        const doc = {
          email,
          message,
          createdAt: new Date(),
          status: "unread",
        };

        await contactCollection.insertOne(doc);
        res.status(200).json({ success: true });
      } catch (err) {
        console.error("Error saving contact message:", err);
        res.status(500).json({ error: "Failed to save message" });
      }
    });

    // Send a ping to confirm a successful connection
    // await client.db("admin").command({ ping: 1 });
    console.log(
      "Pinged your deployment. You successfully connected to MongoDB!"
    );
  } finally {
    // Ensures that the client will close when you finish/error
    //await client.close();
  }
}
run().catch(console.dir);

app.get("/", (req, res) => {
  res.send("Hello World!");
});

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});
