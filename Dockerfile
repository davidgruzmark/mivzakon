FROM node:24-alpine

WORKDIR /app

# Create data directory for persistent storage
RUN mkdir -p /app/data

# Install production dependencies
COPY package*.json ./
RUN npm install --omit=dev

# Copy application code
COPY . .

# OpenShift 4 arbitrary non-root UID compatibility:
# Set group ownership to root group (GID 0) and make files group-writable
RUN chown -R 1001:0 /app && \
    chgrp -R 0 /app && \
    chmod -R g=u /app

# Run as non-root user (OpenShift overrides with an arbitrary UID in group 0)
USER 1001

EXPOSE 3000

CMD ["npm", "start"]
