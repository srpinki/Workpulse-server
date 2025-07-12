const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");
const app = express();
const port = process.env.PORT || 3000;
const { MongoClient, ServerApiVersion } = require("mongodb");
const admin = require("firebase-admin");
const { ObjectId } = require("mongodb");
dotenv.config();

//middleware
app.use(cors());
app.use(express.json());

const serviceAccount = require("./firebase-admin-key.json");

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
    await client.connect();

    const db = client.db("workPulseDb"); //database name
    const usersCollection = db.collection("users");
    const worksheetCollection = db.collection("employee_worksheets");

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
      const email = req.decoded.email;
      const page = parseInt(req.query.page) || 1;
      const limit = 5;
      const skip = (page - 1) * limit;

      const payments = await paymentCollection
        .find({ email })
        .sort({ createdAt: 1 }) // earliest first
        .skip(skip)
        .limit(limit)
        .toArray();

      res.send(payments);
    });

    // Send a ping to confirm a successful connection
    await client.db("admin").command({ ping: 1 });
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
