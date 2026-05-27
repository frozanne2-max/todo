// bad-code.js
const password = "admin123";  // hardcoded credential
function getUser(id) {
  return db.query(`SELECT * FROM users WHERE id = ${id}`); // SQL injection
}

test
