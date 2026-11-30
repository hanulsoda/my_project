'use strict';

// Training connection table of the reading coach: `trainingKey` (set on each finding in coach.js)
// -> what the teacher is pointed to. The director may edit names and addresses here.
// - name: the activity's name, shown to the teacher.
// - href: path on the academy site (dahim.kr), or null when the training is done by the teacher
//   without a tool. A key missing from this table is fine: the route then answers `training: null`.
const TRAININGS = {
  'chunk-reading': { name: '끊어 읽기', href: '/reading/chunking/slash_practice.php' },
  'line-tracking': { name: '손가락·자로 줄 따라 읽기', href: null },
  'three-depth-reading': { name: '세 가지 깊이로 읽기', href: '/students/reading3/' },
  'line-review': { name: '그 줄을 선생님과 같이 보고 모르는 낱말 확인', href: null },
  'short-passages': { name: '짧은 지문부터 집중 시간 늘리기', href: null },
};

module.exports = { TRAININGS };
