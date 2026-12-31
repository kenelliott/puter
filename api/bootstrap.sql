-- Run once, only by the Docker image on a fresh PostgreSQL volume.
-- The application cannot change this ownership marker.
CREATE SCHEMA bootstrap;
CREATE TABLE bootstrap.identity (target text PRIMARY KEY);
INSERT INTO bootstrap.identity VALUES (current_database());

SELECT format('CREATE ROLE %I LOGIN PASSWORD %L',
              current_database() || '_app', 'local-' || current_database())
WHERE current_database() IN ('puter_dev', 'puter_test') \gexec
SELECT format('GRANT CREATE ON DATABASE %I TO %I', current_database(), current_database() || '_app') \gexec
SELECT format('GRANT CREATE ON SCHEMA public TO %I', current_database() || '_app') \gexec
SELECT format('GRANT USAGE ON SCHEMA bootstrap TO %I', current_database() || '_app') \gexec
SELECT format('GRANT SELECT ON bootstrap.identity TO %I', current_database() || '_app') \gexec
