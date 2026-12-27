'use strict';

async function saveTopicLinks(client, topicId, { contentUrl, assignmentUrl }) {
  await client.query('DELETE FROM topic_links WHERE topic_id = $1', [topicId]);
  for (const [kind, url] of [['source', contentUrl], ['homework', assignmentUrl]]) {
    if (url) {
      await client.query(
        'INSERT INTO topic_links (topic_id, link_type, url) VALUES ($1, $2, $3)',
        [topicId, kind, url]
      );
    }
  }
}

module.exports = { saveTopicLinks };
