#!/bin/bash
# Seeds a demo account and content through the real API.
set -e
BASE=http://localhost:3000
JAR=/tmp/demo-cookies.txt
rm -f "$JAR"

api() { # method path [json-body]
  local method=$1 path=$2 body=$3
  if [ -n "$body" ]; then
    curl -s -b "$JAR" -c "$JAR" -X "$method" "$BASE$path" -H 'Content-Type: application/json' -d "$body"
  else
    curl -s -b "$JAR" -c "$JAR" -X "$method" "$BASE$path"
  fi
}

echo "1. Sign up sample user"
api POST /api/auth/sign-up/email '{"name":"Demo User","email":"demo@studio.dev","password":"demo-password-123"}' | head -c 120; echo

echo "2. Create project"
PROJECT=$(api POST /api/projects '{"name":"Product Launch","description":"A 15-second teaser for the app"}')
PROJECT_ID=$(echo "$PROJECT" | python3 -c "import sys,json; print(json.load(sys.stdin)['project']['id'])")
echo "   project: $PROJECT_ID"

echo "3. Create scene"
SCENE=$(api POST "/api/projects/$PROJECT_ID/scenes" '{"title":"Cold Open","description":"Neon title, then the tagline"}')
SCENE_ID=$(echo "$SCENE" | python3 -c "import sys,json; print(json.load(sys.stdin)['scene']['id'])")
echo "   scene: $SCENE_ID"

echo "4. Add two prompt items on Video 1"
TIMELINE=$(api GET "/api/scenes/$SCENE_ID")
VIDEO_TRACK=$(echo "$TIMELINE" | python3 -c "import sys,json; d=json.load(sys.stdin); print([t['id'] for t in d['timeline']['tracks'] if t['type']=='video'][0])")
ITEM1=$(api POST "/api/tracks/$VIDEO_TRACK/items" '{"source":"prompt","prompt":"A bold neon title card: INTRODUCE with electric violet glow, letters flickering in with staggered springs, subtle film grain","startFrame":0,"durationInFrames":150}')
ITEM1_ID=$(echo "$ITEM1" | python3 -c "import sys,json; print(json.load(sys.stdin)['itemId'])")
ITEM2=$(api POST "/api/tracks/$VIDEO_TRACK/items" '{"source":"prompt","prompt":"The tagline COMING 2027 rising with a smooth ease, on a deep dark background with drifting particles","startFrame":150,"durationInFrames":150}')
ITEM2_ID=$(echo "$ITEM2" | python3 -c "import sys,json; print(json.load(sys.stdin)['itemId'])")
echo "   items: $ITEM1_ID $ITEM2_ID"

echo "5. Generate the first item"
JOB=$(api POST "/api/items/$ITEM1_ID/generate")
JOB_ID=$(echo "$JOB" | python3 -c "import sys,json; print(json.load(sys.stdin)['jobId'])")
echo "   job: $JOB_ID"
echo "$JOB_ID" > /tmp/demo-job.txt
echo "PROJECT_ID=$PROJECT_ID SCENE_ID=$SCENE_ID ITEM1=$ITEM1_ID ITEM2=$ITEM2_ID" > /tmp/demo-ids.txt
echo "seeded."
