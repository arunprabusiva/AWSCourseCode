// Side lesson: Jenkins. Runs the same tests as .github/workflows/ci.yml.
// Needs the NodeJS plugin with an installation named node24 (Manage Jenkins → Tools).
pipeline {
  agent any
  tools { nodejs 'node24' }
  options {
    timeout(time: 15, unit: 'MINUTES')
    buildDiscarder(logRotator(numToKeepStr: '20'))
  }
  triggers { pollSCM('H/5 * * * *') }    // a webhook is better when GitHub can reach Jenkins
  stages {
    stage('API tests') {
      steps { dir('app/api') { sh 'npm ci && npm test' } }
    }
    stage('Frontend') {
      steps { dir('app/frontend') { sh 'npm ci && npm test && npm run build' } }
    }
    stage('Archive') {
      steps { archiveArtifacts artifacts: 'app/frontend/dist/**', fingerprint: true }
    }
  }
  post {
    failure { echo "Build ${env.BUILD_NUMBER} failed: ${env.BUILD_URL}" }
  }
}
