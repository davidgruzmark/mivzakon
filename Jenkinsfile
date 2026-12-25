pipeline {
    agent any

    environment {
        REPO_NAME = 'mivzakon'
        GITEA_URL = 'http://gitea.gitea.svc:3000/cicd-medic/mivzakon.git'
        BRANCH = 'main'
        JENKINS_WEBHOOK_URL = 'http://cicd-medic-backend.default.svc:3000/api/webhooks/jenkins'
        ARGOCD_SERVER = 'http://argocd-server.argocd.svc:80'
        ARGOCD_WEBHOOK_URL = 'http://cicd-medic-backend.default.svc:3000/api/webhooks/argocd'
    }

    stages {
        stage('Notify Start') {
            steps {
                script {
                    echo "Notifying CI/CD Medic backend: build #${BUILD_NUMBER} is RUNNING..."
                    sh '''
                        curl -s -X POST "${JENKINS_WEBHOOK_URL}" \
                            -H "Content-Type: application/json" \
                            -d "{\\"repo\\":\\"${REPO_NAME}\\",\\"status\\":\\"RUNNING\\",\\"buildNumber\\":\\"${BUILD_NUMBER}\\",\\"branch\\":\\"${BRANCH}\\"}" || true
                    '''
                }
            }
        }

        stage('Checkout') {
            steps {
                checkout([
                    $class: 'GitSCM',
                    branches: [[name: "*/${BRANCH}"]],
                    userRemoteConfigs: [[url: "${GITEA_URL}"]]
                ])
            }
        }

        stage('Test & Validate Source') {
            steps {
                sh '''
                    echo "Installing dependencies and running tests..."
                    npm test
                '''
            }
        }

        stage('Validate Dockerfile') {
            steps {
                sh '''
                    echo "Validating Dockerfile syntax and structure..."
                    test -f Dockerfile
                    grep -E "^FROM " Dockerfile
                    grep -E "^EXPOSE " Dockerfile
                    grep -E "^CMD " Dockerfile

                    if command -v hadolint >/dev/null 2>&1; then
                        echo "Running hadolint..."
                        hadolint Dockerfile || true
                    fi

                    if command -v docker >/dev/null 2>&1; then
                        echo "Validating Docker build..."
                        docker build -t "${REPO_NAME}:test-${BUILD_NUMBER}" .
                    fi
                '''
            }
        }

        stage('Validate Helm Chart') {
            steps {
                sh '''
                    echo "Validating Helm chart..."
                    helm lint helm/
                    helm template "${REPO_NAME}" helm/
                '''
            }
        }

        stage('Trigger GitOps Sync') {
            steps {
                script {
                    echo "Triggering and reporting ArgoCD GitOps sync..."
                    sh '''
                        # Trigger ArgoCD application sync
                        if command -v argocd >/dev/null 2>&1; then
                            argocd app sync "${REPO_NAME}" --server "${ARGOCD_SERVER#http://}" --insecure || true
                        else
                            curl -s -X POST "${ARGOCD_SERVER}/api/v1/applications/${REPO_NAME}/sync" \
                                -H "Content-Type: application/json" \
                                -d '{"revision":"main","prune":true}' || true
                        fi

                        # Report GitOps sync status to CI/CD Medic backend
                        curl -s -X POST "${ARGOCD_WEBHOOK_URL}" \
                            -H "Content-Type: application/json" \
                            -d "{\\"repo\\":\\"${REPO_NAME}\\",\\"app\\":\\"${REPO_NAME}\\",\\"status\\":\\"SYNCED\\",\\"buildNumber\\":\\"${BUILD_NUMBER}\\"}" || true
                    '''
                }
            }
        }
    }

    post {
        always {
            script {
                def buildStatus = currentBuild.currentResult ?: 'UNKNOWN'
                echo "Pipeline finished with status: ${buildStatus}. Sending final notification..."
                sh """
                    curl -s -X POST "${JENKINS_WEBHOOK_URL}" \
                        -H "Content-Type: application/json" \
                        -d '{"repo":"${REPO_NAME}","status":"${buildStatus}","buildNumber":"${BUILD_NUMBER}","branch":"${BRANCH}"}' || true
                """
            }
        }
    }
}
