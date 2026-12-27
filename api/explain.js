module.exports = function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Use POST' });
  }

  const { regex } = req.body || {};
  if (!regex) {
    return res.status(400).json({ error: 'No regex provided' });
  }

  return res.status(200).json({ explanation: `Backend received: ${regex}` });
};