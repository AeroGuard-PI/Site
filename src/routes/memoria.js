var express = require("express");
var router = express.Router();
var memoriaController = require("../controllers/memoriaController");

router.get("/eficiencia/:empresaId", memoriaController.eficiencia);

module.exports = router;
